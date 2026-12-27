//! Sign in with ChatGPT, for people who would rather use their own plan than a local model. Written from OpenAI's guide for
//! open-source local apps (developers.openai.com/siwc/token-sharing-open-source). Only the service runs this.
//!
//! Requests made here leave the computer. Nothing does unless the person chose ChatGPT and signed in.
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, json};

const AUTHORIZE: &str = "https://auth.openai.com/api/accounts/authorize";
const TOKEN: &str = "https://auth.openai.com/api/accounts/oauth/token";
const DISCOVERY: &str = "https://auth.openai.com/.well-known/openid-configuration";
const ISSUER: &str = "https://auth.openai.com";
const API: &str = "https://api.openai.com/v1";
const SCOPE: &str = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const PLAN_SCOPE: &str = "chatgpt.tokens.use.direct";
// The name OpenAI shows the person; the same for every installation.
const APP: &str = "Ersa Search";
pub const USAGE: &str = "https://chatgpt.com/settings/usage";

// Refresh tokens are used once, so only one refresh may run.
static REFRESH: Mutex<()> = Mutex::new(());

fn path() -> PathBuf {
    glib::user_config_dir().join("ersa-search/chatgpt.json")
}

fn load() -> Value {
    std::fs::read(path())
        .ok()
        .and_then(|text| serde_json::from_slice(&text).ok())
        .unwrap_or_else(|| json!({}))
}

// The file holds tokens: written whole, readable by its owner only.
fn save(value: &Value) -> Result<(), String> {
    let path = path();
    let directory = path.parent().unwrap();
    let write = || -> std::io::Result<()> {
        std::fs::create_dir_all(directory)?;
        let temp = tempfile::NamedTempFile::new_in(directory)?;
        std::fs::write(temp.path(), value.to_string())?;
        temp.persist(&path).map_err(|e| e.error)?;
        Ok(())
    };
    write().map_err(|_| "Could not save the ChatGPT sign-in.".into())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}

pub fn signed_in() -> bool {
    let account = load();
    account["refresh_token"].is_string()
        && account["scope"]
            .as_str()
            .is_some_and(|scope| scope.split(' ').any(|s| s == PLAN_SCOPE))
}

pub fn email() -> String {
    load()["email"].as_str().unwrap_or_default().to_owned()
}

/// (slug, name) of what the account may use, as the server listed them.
pub fn models() -> Vec<(String, String)> {
    load()["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| Some((model[0].as_str()?.to_owned(), model[1].as_str()?.to_owned())))
        .collect()
}

pub fn model() -> String {
    let chosen = load()["model"].as_str().map(str::to_owned);
    chosen
        .filter(|chosen| models().iter().any(|(slug, _)| slug == chosen))
        .or_else(|| models().first().map(|(slug, _)| slug.clone()))
        .unwrap_or_default()
}

pub fn label() -> String {
    let model = model();
    let name = models().into_iter().find(|(slug, _)| *slug == model);
    name.map_or("ChatGPT".into(), |(_, name)| format!("ChatGPT · {name}"))
}

pub fn choose(model: &str) -> Result<(), String> {
    if !models().iter().any(|(slug, _)| slug == model) {
        return Err("Unknown model.".into());
    }
    let mut account = load();
    account["model"] = model.into();
    save(&account)
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

fn decode(text: &str) -> String {
    let mut out = Vec::new();
    let mut bytes = text.bytes();
    while let Some(byte) = bytes.next() {
        match byte {
            b'+' => out.push(b' '),
            b'%' => {
                let hex: String = bytes.by_ref().take(2).map(char::from).collect();
                out.push(u8::from_str_radix(&hex, 16).unwrap_or(b'?'));
            }
            _ => out.push(byte),
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn form(fields: &[(&str, &str)]) -> String {
    fields
        .iter()
        .map(|(key, value)| format!("{key}={}", encode(value)))
        .collect::<Vec<_>>()
        .join("&")
}

fn base64url(bytes: &[u8]) -> String {
    glib::base64_encode(bytes)
        .replace('+', "-")
        .replace('/', "_")
        .trim_end_matches('=')
        .to_owned()
}

fn unbase64url(text: &str) -> Vec<u8> {
    let mut text = text.replace('-', "+").replace('_', "/");
    while !text.len().is_multiple_of(4) {
        text.push('=');
    }
    glib::base64_decode(&text)
}

fn random() -> Result<String, String> {
    let mut bytes = [0; 32];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut bytes))
        .map_err(|_| "No random numbers.")?;
    Ok(base64url(&bytes))
}

fn challenge(verifier: &str) -> String {
    let mut checksum = glib::Checksum::new(glib::ChecksumType::Sha256).expect("SHA-256 exists");
    checksum.update(verifier.as_bytes());
    base64url(&checksum.digest())
}

// Stays the same for this installation and says nothing about the person.
fn host_id(account: &mut Value) -> Result<String, String> {
    if let Some(id) = account["host_id"].as_str() {
        return Ok(id.to_owned());
    }
    let id = format!("urn:uuid:{}", glib::uuid_string_random());
    account["host_id"] = id.clone().into();
    save(account)?;
    Ok(id)
}

struct Response {
    status: u16,
    body: String,
}

// Secrets go to curl through its input and a private file, never on its command line.
fn http(
    url: &str,
    headers: &[String],
    body: Option<&str>,
    seconds: u32,
    stop: impl Fn() -> bool,
) -> Result<Response, String> {
    let io = |_| "Could not run curl.".to_owned();
    let mut request = tempfile::NamedTempFile::new().map_err(io)?;
    let output = tempfile::NamedTempFile::new().map_err(io)?;
    let mut command = Command::new("curl");
    command
        .args(["-q", "-sS", "-N", "--proto", "=https", "--max-time"])
        .arg(seconds.to_string())
        .args(["-H", "@-", "-w", "%{http_code}", "-o"])
        .arg(output.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(body) = body {
        request.write_all(body.as_bytes()).map_err(io)?;
        command
            .arg("--data-binary")
            .arg(format!("@{}", request.path().display()));
    }
    command.arg(url);
    let mut child = command.spawn().map_err(io)?;
    child
        .stdin
        .take()
        .unwrap()
        .write_all(headers.join("\n").as_bytes())
        .map_err(io)?;
    while child.try_wait().map_err(io)?.is_none() {
        if stop() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Cancelled".into());
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    let done = child.wait_with_output().map_err(io)?;
    let status = String::from_utf8_lossy(&done.stdout).parse().unwrap_or(0);
    if !done.status.success() || status == 0 {
        return Err("Could not reach OpenAI. Check your connection.".into());
    }
    let body = std::fs::read_to_string(output.path()).map_err(io)?;
    Ok(Response { status, body })
}

fn token_request(fields: &[(&str, &str)]) -> Result<Value, String> {
    let response = http(
        TOKEN,
        &["Content-Type: application/x-www-form-urlencoded".into()],
        Some(&form(fields)),
        30,
        || false,
    )?;
    let value: Value = serde_json::from_str(&response.body).unwrap_or_default();
    if response.status != 200 {
        let code = value["error"]["code"]
            .as_str()
            .or_else(|| value["error"].as_str())
            .unwrap_or("unknown");
        return Err(format!("ChatGPT refused the sign-in ({code})."));
    }
    Ok(value)
}

fn keep(account: &mut Value, tokens: &Value) {
    for key in ["access_token", "refresh_token", "id_token", "scope"] {
        if tokens[key].is_string() {
            account[key] = tokens[key].clone();
        }
    }
    account["expires_at"] = (now() + tokens["expires_in"].as_u64().unwrap_or(3600)).into();
}

/// The claims of an ID token that came straight from the token endpoint over TLS. That connection vouches for it (OpenID
/// Connect Core 3.1.3.7); the issuer, audience, expiry and nonce are still checked.
fn claims(token: &str, client: &str, nonce: &str) -> Result<Value, String> {
    let claims: Value = token
        .split('.')
        .nth(1)
        .map(unbase64url)
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or("Could not read the sign-in.")?;
    let audience = claims["aud"] == client
        || claims["aud"]
            .as_array()
            .is_some_and(|all| all.iter().any(|aud| aud == client));
    if claims["iss"] != ISSUER
        || !audience
        || claims["nonce"] != nonce
        || claims["exp"].as_u64().is_none_or(|exp| exp < now())
    {
        return Err("The sign-in did not check out.".into());
    }
    Ok(claims)
}

/// The query of the redirect, once one with our state arrives.
fn wait_for_redirect(
    listener: &TcpListener,
    state: &str,
    cancel: &AtomicBool,
) -> Result<Vec<(String, String)>, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(300) {
        if cancel.load(Ordering::Relaxed) {
            return Err("Sign-in cancelled.".into());
        }
        let Ok((mut stream, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut buffer = [0; 8192];
        let read = stream.read(&mut buffer).unwrap_or(0);
        let request = String::from_utf8_lossy(&buffer[..read]);
        let query = request
            .split_whitespace()
            .nth(1)
            .and_then(|target| target.strip_prefix("/auth/callback?"));
        let fields: Vec<(String, String)> = query
            .into_iter()
            .flat_map(|query| query.split('&'))
            .filter_map(|pair| pair.split_once('='))
            .map(|(key, value)| (decode(key), decode(value)))
            .collect();
        let ours = fields.iter().any(|(k, v)| k == "state" && v == state);
        let (status, text) = if ours {
            ("200 OK", "You can close this tab and go back to Ersa.")
        } else {
            ("404 Not Found", "Nothing here.")
        };
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
            text.len()
        );
        if ours {
            return Ok(fields);
        }
    }
    Err("Sign-in timed out.".into())
}

/// Opens the browser, waits for the person to agree, and keeps the tokens. Blocks for as long as that takes.
pub fn sign_in(open: impl FnOnce(String), cancel: &AtomicBool) -> Result<(), String> {
    let mut account = load();
    let host = host_id(&mut account)?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 1455))
        .or_else(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))
        .map_err(|_| "Could not listen for the sign-in.")?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://127.0.0.1:{port}/auth/callback");
    let (state, nonce, verifier) = (random()?, random()?, random()?);
    // The first time registers this app with the account; later sign-ins reuse the id that gave.
    let known = account["client_id"].as_str().map(str::to_owned);
    let code_challenge = challenge(&verifier);
    let mut fields = vec![
        (
            "client_id",
            known.as_deref().unwrap_or("dynamic_agent_client"),
        ),
        ("ext_agent_host_id", host.as_str()),
        ("response_type", "code"),
        ("redirect_uri", redirect.as_str()),
        ("scope", SCOPE),
        ("resource", API),
        ("state", state.as_str()),
        ("nonce", nonce.as_str()),
        ("code_challenge_method", "S256"),
        ("code_challenge", code_challenge.as_str()),
    ];
    if known.is_none() {
        fields.push(("agent_name_hint", APP));
    }
    open(format!("{AUTHORIZE}?{}", form(&fields)));

    let reply = wait_for_redirect(&listener, &state, cancel)?;
    let field = |name: &str| {
        reply
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    };
    if let Some(error) = field("error") {
        return Err(format!("Sign-in was not completed ({error})."));
    }
    let code = field("code").ok_or("Sign-in returned no code.")?;
    let client = match (&known, field("client_id")) {
        (Some(known), Some(given)) if known != given => {
            return Err("Sign-in answered for another registration.".into());
        }
        (Some(known), _) => known.clone(),
        (None, Some(given)) if given != "dynamic_agent_client" => given.to_owned(),
        _ => return Err("ChatGPT did not finish registering this app.".into()),
    };
    let tokens = token_request(&[
        ("grant_type", "authorization_code"),
        ("client_id", &client),
        ("code", code),
        ("code_verifier", &verifier),
        ("redirect_uri", &redirect),
        ("resource", API),
    ])?;
    let claims = claims(
        tokens["id_token"].as_str().unwrap_or_default(),
        &client,
        &nonce,
    )?;
    account["client_id"] = client.into();
    account["sub"] = claims["sub"].clone();
    account["email"] = claims["email"].clone();
    keep(&mut account, &tokens);
    save(&account)?;
    if !signed_in() {
        return Err("Signed in, but using your ChatGPT plan was not allowed.".into());
    }
    refresh_models()
}

/// A token that is still good, refreshed when it is nearly not.
fn access_token() -> Result<String, String> {
    let _only_one = REFRESH.lock().unwrap_or_else(|e| e.into_inner());
    let mut account = load();
    let text = |value: &Value| value.as_str().map(str::to_owned);
    if account["expires_at"].as_u64().unwrap_or(0) > now() + 60
        && let Some(token) = text(&account["access_token"])
    {
        return Ok(token);
    }
    let (Some(client), Some(refresh)) =
        (text(&account["client_id"]), text(&account["refresh_token"]))
    else {
        return Err("Sign in with ChatGPT again.".into());
    };
    match token_request(&[
        ("grant_type", "refresh_token"),
        ("client_id", &client),
        ("refresh_token", &refresh),
        ("resource", API),
    ]) {
        Ok(tokens) => {
            keep(&mut account, &tokens);
            save(&account)?;
            text(&account["access_token"]).ok_or("Sign in with ChatGPT again.".into())
        }
        Err(error) => {
            // A network failure keeps the tokens; a refusal means they are spent.
            if error.contains("invalid_grant")
                || error.contains("refresh_token")
                || error.contains("token_expired")
            {
                forget(&mut account)?;
                return Err("Sign in with ChatGPT again.".into());
            }
            Err(error)
        }
    }
}

// The registration and host id stay, for the next sign-in.
fn forget(account: &mut Value) -> Result<(), String> {
    if let Some(account) = account.as_object_mut() {
        account.retain(|key, _| matches!(key.as_str(), "host_id" | "client_id" | "model"));
    }
    save(account)
}

/// Removes the tokens here and asks OpenAI to end the session. Says so if OpenAI could not be told.
pub fn sign_out() -> Result<(), String> {
    let mut account = load();
    let revoked = (|| {
        let endpoint: Value =
            serde_json::from_str(&http(DISCOVERY, &[], None, 15, || false).ok()?.body).ok()?;
        let body = form(&[
            ("token", account["refresh_token"].as_str()?),
            ("token_type_hint", "refresh_token"),
            ("client_id", account["client_id"].as_str()?),
        ]);
        let response = http(
            endpoint["revocation_endpoint"].as_str()?,
            &["Content-Type: application/x-www-form-urlencoded".into()],
            Some(&body),
            15,
            || false,
        )
        .ok()?;
        (response.status == 200).then_some(())
    })();
    forget(&mut account)?;
    revoked.ok_or_else(|| {
        "Signed out here. OpenAI could not be told; disconnect Ersa in ChatGPT's settings.".into()
    })
}

fn refresh_models() -> Result<(), String> {
    let response = http(
        &format!("{API}/models"),
        &[format!("Authorization: Bearer {}", access_token()?)],
        None,
        30,
        || false,
    )?;
    let value: Value = serde_json::from_str(&response.body).unwrap_or_default();
    let listed: Vec<Value> = value["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|model| model["visibility"] == "list")
        .filter_map(|model| {
            let slug = model["slug"].as_str()?;
            Some(json!([
                slug,
                model["display_name"].as_str().unwrap_or(slug)
            ]))
        })
        .collect();
    if listed.is_empty() {
        return Err("Your plan lists no models for apps.".into());
    }
    let mut account = load();
    account["models"] = listed.into();
    save(&account)
}

fn refusal(status: u16, code: &str) -> String {
    match code {
        "subscription_sharing_usage_limit_exceeded" => {
            format!("Your ChatGPT plan limit is reached. See {USAGE}")
        }
        "subscription_sharing_user_not_eligible" => {
            "This ChatGPT account cannot be used in apps. It needs Plus or Pro.".into()
        }
        _ if status == 401 => "Sign in with ChatGPT again.".into(),
        _ if code.is_empty() => format!("ChatGPT did not answer (HTTP {status})."),
        _ => format!("ChatGPT did not answer ({code})."),
    }
}

/// An answer, and the (title, address) of each page it cites.
#[derive(Debug)]
pub struct Answer {
    pub text: String,
    pub sources: Vec<(String, String)>,
    // What the model produced, to hand back if it called a tool.
    items: Vec<Value>,
}

/// Search shows plain text and lists sources itself, so inline citations and emphasis are taken out.
fn plain(text: &str) -> String {
    let mut out = text.replace("**", "");
    while let Some(start) = out.find(" ([") {
        let Some(end) = out[start..].find("))") else {
            break;
        };
        if !out[start..start + end].contains("](http") {
            break;
        }
        out.replace_range(start..start + end + 2, "");
    }
    out
}

// Adds the pages a finished output item cites, each once.
fn cite(item: &Value, sources: &mut Vec<(String, String)>) {
    for note in item["content"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|part| part["annotations"].as_array().into_iter().flatten())
        .filter(|note| note["type"] == "url_citation")
    {
        let Some(url) = note["url"]
            .as_str()
            .filter(|url| url.starts_with("https://"))
        else {
            continue;
        };
        if sources.len() < 5 && !sources.iter().any(|(_, known)| known == url) {
            sources.push((
                note["title"].as_str().unwrap_or(url).to_owned(),
                url.to_owned(),
            ));
        }
    }
}

/// The finished response in the event stream.
fn read_stream(status: u16, body: &str) -> Result<Answer, String> {
    if status != 200 {
        let value: Value = serde_json::from_str(body).unwrap_or_default();
        return Err(refusal(
            status,
            value["error"]["code"].as_str().unwrap_or_default(),
        ));
    }
    let mut text = String::new();
    let mut sources = Vec::new();
    let mut items = Vec::new();
    for event in body
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .filter_map(|data| serde_json::from_str::<Value>(data.trim()).ok())
    {
        match event["type"].as_str().unwrap_or_default() {
            "response.output_text.delta" => {
                text.push_str(event["delta"].as_str().unwrap_or_default())
            }
            "response.output_item.done" => {
                cite(&event["item"], &mut sources);
                items.push(event["item"].clone());
            }
            "response.completed" => {
                return Ok(Answer {
                    text: plain(&text),
                    sources,
                    items,
                });
            }
            "response.failed" | "response.incomplete" | "error" => {
                let code = event["response"]["error"]["code"]
                    .as_str()
                    .or_else(|| event["code"].as_str())
                    .unwrap_or_default();
                return Err(refusal(status, code));
            }
            _ => {}
        }
    }
    Err("The answer from ChatGPT was cut off.".into())
}

/// Answers chat messages, the shape the local model takes, so callers need not know which is answering. With `web`, ChatGPT
/// may search for itself; an account or model that does not allow that answers without. With `tools`, it may also act on
/// this computer through them.
pub fn complete(
    messages: &[Value],
    web: bool,
    tools: &[(&str, &str, Value)],
    stop: impl Fn() -> bool,
) -> Result<Answer, String> {
    let (system, input): (Vec<&Value>, Vec<&Value>) = messages
        .iter()
        .partition(|message| message["role"] == "system");
    let instructions: Vec<&str> = system
        .iter()
        .filter_map(|m| m["content"].as_str())
        .collect();
    let mut input: Vec<Value> = input.into_iter().cloned().collect();
    let mut offered: Vec<Value> = tools
        .iter()
        .map(|(name, description, schema)| {
            json!({"type": "function", "name": name, "description": description, "parameters": schema, "strict": false})
        })
        .collect();
    if web {
        offered.push(json!({"type": "web_search"}));
    }
    // A few rounds of tool use are plenty.
    for _ in 0..5 {
        let mut body = json!({
            "model": model(),
            "instructions": instructions.join("\n"),
            "input": input,
            "store": false,
            "stream": true,
            // Lets a tool's result be handed back without the server remembering anything.
            "include": ["reasoning.encrypted_content"],
        });
        if !offered.is_empty() {
            body["tools"] = offered.clone().into();
        }
        let response = http(
            &format!("{API}/responses"),
            &[
                format!("Authorization: Bearer {}", access_token()?),
                "Content-Type: application/json".into(),
            ],
            Some(&body.to_string()),
            120,
            &stop,
        )?;
        let searching = offered.iter().any(|tool| tool["type"] == "web_search");
        if searching
            && matches!(response.status, 400 | 403)
            && response.body.contains("unsupported_capability")
        {
            offered.retain(|tool| tool["type"] != "web_search");
            continue;
        }
        let answer = read_stream(response.status, &response.body)?;
        let calls: Vec<Value> = answer
            .items
            .iter()
            .filter(|item| item["type"] == "function_call")
            .cloned()
            .collect();
        if calls.is_empty() {
            return Ok(answer);
        }
        input.extend(answer.items);
        for call in calls {
            let name = call["name"].as_str().unwrap_or_default();
            let arguments: Value = serde_json::from_str(call["arguments"].as_str().unwrap_or("{}"))
                .unwrap_or_default();
            let known = tools.iter().any(|(tool, ..)| *tool == name);
            let output = if known && !stop() {
                crate::tools::call(name, &arguments)
                    .unwrap_or_else(|error| format!("Failed: {error}"))
            } else {
                "Not available.".to_owned()
            };
            input.push(json!({"type": "function_call_output", "call_id": call["call_id"], "output": output}));
        }
    }
    Err("ChatGPT kept using tools without answering.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_the_published_example() {
        // RFC 7636, appendix B.
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert_eq!(decode(&encode("a b&c=d/é")), "a b&c=d/é");
    }

    #[test]
    fn id_tokens_must_be_for_this_sign_in() {
        let token = |claims: Value| format!("h.{}.s", base64url(claims.to_string().as_bytes()));
        let good = json!({"iss": ISSUER, "aud": "c", "nonce": "n", "exp": now() + 60, "sub": "u"});
        assert!(claims(&token(good.clone()), "c", "n").is_ok());
        assert!(claims(&token(good.clone()), "other", "n").is_err());
        assert!(claims(&token(good), "c", "other").is_err());
    }

    #[test]
    fn citations_leave_the_text() {
        assert_eq!(
            plain("It is **7.3**. ([kernel.org](https://kernel.org/?a=1)) Done (really)."),
            "It is 7.3. Done (really)."
        );
    }

    #[test]
    fn only_a_completed_stream_counts() {
        let delta = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}\n";
        assert!(read_stream(200, delta).is_err());
        let done = format!("{delta}data: {{\"type\":\"response.completed\"}}\n");
        assert_eq!(read_stream(200, &done).unwrap().text, "hi");
        let cited = format!(
            "data: {}\n{done}",
            json!({"type": "response.output_item.done", "item": {"content": [{"annotations": [
                {"type": "url_citation", "url": "https://example.org/a", "title": "A"}]}]}})
        );
        assert_eq!(read_stream(200, &cited).unwrap().sources[0].0, "A");
        assert!(
            read_stream(
                429,
                "{\"error\":{\"code\":\"subscription_sharing_usage_limit_exceeded\"}}"
            )
            .unwrap_err()
            .contains("limit")
        );
    }
}
