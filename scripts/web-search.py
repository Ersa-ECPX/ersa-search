"""Fetch short public search snippets. Never open result pages or run page scripts."""
import json
import os
import re
from html import unescape
from html.parser import HTMLParser
from urllib.parse import parse_qs, quote, urlencode, urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
import socket
import ssl
import sys


class Results(HTMLParser):
    def __init__(self):
        super().__init__()
        self.items = []
        self.capture = None

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        classes = attributes.get("class", "").split()
        if tag == "a" and "result__a" in classes:
            url = attributes.get("href", "")
            parsed = urlsplit(url)
            if parsed.hostname in ("duckduckgo.com", "html.duckduckgo.com") and parsed.path == "/l/":
                url = parse_qs(parsed.query).get("uddg", [""])[0]
                parsed = urlsplit(url)
            if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username:
                self.capture = None
                return
            self.capture = None
            if len(self.items) < 5 and len(url) <= 2048:
                self.items.append({"url": url, "title": "", "snippet": ""})
                self.capture = "title"
        elif "result__snippet" in classes and self.items:
            self.capture = "snippet"

    def handle_data(self, data):
        if self.capture and self.items:
            item = self.items[-1]
            item[self.capture] = (item[self.capture] + data)[:600]

    def handle_endtag(self, tag):
        if tag in ("a", "div"):
            self.capture = None


def get(url, params, headers=None):
    request = Request(url + "?" + urlencode(params), headers={
        "User-Agent": "ErsaIntelligence/0.1 (local desktop assistant)",
        **(headers or {}),
    })
    with urlopen(request, timeout=6) as response:
        return response.read(1024 * 1024).decode("utf-8", "replace")


def clean(value):
    return unescape(re.sub(r"<[^>]*>", "", value))[:600]


def brave(query, token):
    page = get("https://api.search.brave.com/res/v1/web/search",
               {"q": query, "count": 5}, {"X-Subscription-Token": token, "Accept": "application/json"})
    results = json.loads(page).get("web", {}).get("results", [])
    return [{"url": item["url"], "title": clean(item["title"]), "snippet": clean(item["description"])}
            for item in results if item.get("title") and item.get("description")
            and item.get("url", "").startswith(("http://", "https://"))]


def wikipedia(query):
    page = get("https://en.wikipedia.org/w/api.php", {
        "action": "query", "list": "search", "srsearch": query, "srlimit": 5,
        "srnamespace": 0, "format": "json", "formatversion": 2,
    })
    results = json.loads(page).get("query", {}).get("search", [])
    return [{"url": "https://en.wikipedia.org/wiki/" + quote(item["title"].replace(" ", "_")),
             "title": item["title"], "snippet": clean(item["snippet"])}
            for item in results if item.get("snippet")]


def main():
    query = sys.stdin.read(241).strip()
    if not query or len(query) > 240:
        raise ValueError("Invalid search query")
    token = os.environ.get("BRAVE_SEARCH_API_KEY", "").strip()
    if token:
        print(json.dumps(brave(query, token)))
        return
    parser = Results()
    try:
        page = get("https://html.duckduckgo.com/html/", {"q": query}, {"Accept": "text/html"})
        if "anomaly-modal" not in page and "challenge-form" not in page:
            parser.feed(page)
    except (HTTPError, TimeoutError):
        pass
    results = [item for item in parser.items if item["title"] and item["snippet"]]
    if not results:
        results = wikipedia(query)
        if not results:
            sys.exit("Web search unavailable and Wikipedia found no match.")
    print(json.dumps(results))


if __name__ == "__main__":
    try:
        main()
    except HTTPError as error:
        sys.exit(f"Search provider rejected the request (HTTP {error.code}).")
    except URLError as error:
        if isinstance(error.reason, socket.gaierror):
            sys.exit("Could not resolve the search provider. Check DNS or your connection.")
        if isinstance(error.reason, ssl.SSLError):
            sys.exit("Search provider TLS verification failed.")
        sys.exit("Could not connect to the search provider.")
    except TimeoutError:
        sys.exit("Web lookup timed out.")
    except (ValueError, KeyError, RuntimeError):
        sys.exit("Could not read the search provider response.")
