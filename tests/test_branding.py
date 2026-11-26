"""Check the branding served by the running app, including the login and signup titles."""
import sys
from urllib.request import urlopen

BASE = sys.argv[1]
# Build the retired name without reintroducing it into the source.
retired = "peak" + "cut"

for route, expected in {
    "/": "<title>XOclip:",
    "/login": "<title>Sign in to XOclip</title>",
    "/signup": "<title>Create your XOclip account</title>",
    "/reset": "<title>Reset your XOclip password</title>",
    "/brand/xoclip-logo.svg": '<title id="title">XOclip</title>',
    "/brand/xoclip-logo-light.svg": '<title id="title">XOclip</title>',
    "/favicon.ico": '<title id="title">XOclip</title>',
}.items():
    with urlopen(BASE + route, timeout=5) as response:
        body = response.read().decode("utf-8")
        assert expected in body, (route, expected)
        assert retired not in body.lower(), route
        if route in ("/", "/login", "/signup"):
            assert "no-cache" in response.headers["Cache-Control"], route
            assert "/brand/xoclip-mark.svg" in body, route
    print(f"PASS {route} serves XOclip branding")

with urlopen(BASE + "/", timeout=5) as response:
    landing = response.read().decode("utf-8")

for style in ("bounce", "hype", "clean"):
    for extension, content_type in (("mp4", "video/mp4"), ("jpg", "image/jpeg")):
        route = f"/brand/xoclip-demo-{style}.{extension}"
        assert route in landing, route
        with urlopen(BASE + route, timeout=5) as response:
            assert response.headers.get_content_type() == content_type, route
            assert response.read(16), route
        print(f"PASS {route} loads from the landing page")
