"""Fetch short public search snippets. Never open result pages or run page scripts."""
import json
import os
import re
from html import unescape
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
import socket
import ssl
import sys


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


def searxng(query, address):
    page = get(address.rstrip("/") + "/search", {"q": query, "format": "json"}, {"Accept": "application/json"})
    return [{"url": item["url"], "title": clean(item["title"]), "snippet": clean(item["content"])}
            for item in json.loads(page).get("results", []) if item.get("title") and item.get("content")
            and item.get("url", "").startswith(("http://", "https://"))][:5]


def settings():
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")
    try:
        with open(os.path.join(base, "ersa-search/search.json"), encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return {}


def main():
    query = sys.stdin.read(241).strip()
    if not query or len(query) > 240:
        raise ValueError("Invalid search query")
    chosen = settings()
    token = chosen.get("brave") or os.environ.get("BRAVE_SEARCH_API_KEY", "").strip()
    # Search engines answer unattended requests with a challenge, so without an instance or a key there is only Wikipedia.
    if chosen.get("searxng"):
        results = searxng(query, chosen["searxng"])
    elif token:
        results = brave(query, token)
    else:
        results = wikipedia(query)
    if not results:
        sys.exit("No results. Add a SearXNG address or a Brave Search key to search the whole web.")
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
