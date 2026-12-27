//! Arithmetic typed into the search field: + - * / % ^, parentheses and decimals.

/// The result of `input` as it should be shown, or None if it is not a sum.
pub fn evaluate(input: &str) -> Option<String> {
    let text: Vec<char> = input
        .chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| match c {
            '×' | 'x' => '*',
            '÷' => '/',
            '−' => '-',
            other => other,
        })
        .collect();
    // A lone number is something to search for, not to calculate.
    let operator = |(i, c): (usize, &char)| "+*/%^".contains(*c) || (*c == '-' && i > 0);
    if text.len() > 200 || !text.iter().enumerate().any(operator) {
        return None;
    }
    let mut parser = Parser {
        text,
        at: 0,
        depth: 0,
    };
    let value = parser.sum()?;
    if parser.at != parser.text.len() || !value.is_finite() {
        return None;
    }
    Some(format(value))
}

fn format(value: f64) -> String {
    // Ten places hide binary noise such as 0.1 + 0.2 = 0.30000000000000004.
    let text = format!("{value:.10}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    if text == "-0" {
        "0".into()
    } else {
        text.into()
    }
}

struct Parser {
    text: Vec<char>,
    at: usize,
    depth: u32,
}

impl Parser {
    fn take(&mut self, wanted: char) -> bool {
        let found = self.text.get(self.at) == Some(&wanted);
        self.at += usize::from(found);
        found
    }

    fn sum(&mut self) -> Option<f64> {
        let mut value = self.product()?;
        loop {
            if self.take('+') {
                value += self.product()?;
            } else if self.take('-') {
                value -= self.product()?;
            } else {
                return Some(value);
            }
        }
    }

    fn product(&mut self) -> Option<f64> {
        let mut value = self.signed()?;
        loop {
            if self.take('*') {
                value *= self.signed()?;
            } else if self.take('/') {
                value /= self.signed()?;
            } else if self.take('%') {
                value %= self.signed()?;
            } else {
                return Some(value);
            }
        }
    }

    // The sign binds more loosely than the power, so -2^2 is -4.
    fn signed(&mut self) -> Option<f64> {
        self.depth += 1;
        if self.depth > 64 {
            return None;
        }
        let value = if self.take('-') {
            -self.signed()?
        } else if self.take('+') {
            self.signed()?
        } else {
            let base = self.atom()?;
            if self.take('^') {
                base.powf(self.signed()?)
            } else {
                base
            }
        };
        self.depth -= 1;
        Some(value)
    }

    fn atom(&mut self) -> Option<f64> {
        if self.take('(') {
            let value = self.sum()?;
            return self.take(')').then_some(value);
        }
        let start = self.at;
        while self
            .text
            .get(self.at)
            .is_some_and(|c| c.is_ascii_digit() || *c == '.')
        {
            self.at += 1;
        }
        self.text[start..self.at]
            .iter()
            .collect::<String>()
            .parse()
            .ok()
    }
}

#[cfg(test)]
mod tests {
    use super::evaluate;

    #[test]
    fn sums() {
        for (input, expected) in [
            ("3+3", "6"),
            ("3+3/3", "4"),
            ("(3 + 3) / 3", "2"),
            ("2^3^2", "512"),
            ("-2^2", "-4"),
            ("0.1+0.2", "0.3"),
            ("10 % 4", "2"),
            ("6 x 7", "42"),
            ("1/3", "0.3333333333"),
        ] {
            assert_eq!(evaluate(input).as_deref(), Some(expected), "{input}");
        }
    }

    #[test]
    fn not_sums() {
        for input in [
            "",
            "42",
            "-5",
            "firefox",
            "3+",
            "(2+3",
            "1/0",
            "c++",
            "2+2 apples",
        ] {
            assert_eq!(evaluate(input), None, "{input}");
        }
        assert_eq!(evaluate(&"(".repeat(150)), None);
        assert_eq!(evaluate(&format!("{}1", "-".repeat(150))), None);
    }
}
