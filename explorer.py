"""Loopback-only viewer. Expose only viewer resources and indexed PHB files."""
import argparse
import json
import re
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
SETUP = (
    "Use Nova Chrysalia to decompile the map data from your Steam library:\n"
    r"steamapps\common\LIGHTNING RETURNS FINAL FANTASY XIII\weiss_data\scene\lay"
    "\nDrag the extracted folder onto Start.cmd or run:\n"
    r'  Start.cmd "C:\path\to\wpk_dumps"'
)
STATIC = {"index.html": "text/html", "app.js": "text/javascript", "physics.js": "text/javascript",
          "phb.js": "text/javascript",
          "three.js": "text/javascript", "OrbitControls.js": "text/javascript", "style.css": "text/css"}
LOCATIONS = {
    "002": "Luxerion North Station",
    "006": "Luxerion South Station",
    "009": "Luxerion Cathedral",
    "014": "Luxerion Phone Booth",
    "015": "Luxerion Graveyard",
    "040": "Luxerion Cathedral (2)",
    "049": "Luxerion Cathedral (3)",
    "100": "Yusnaan Station",
    "101": "Yusnaan Station (2)",
    "104": "Yusnaan Slaughterhouse",
    "107": "Yusnaan Warehouse",
    "115": "Yusnaan Augur's Quarter Gate",
    "118": "Yusnaan Palace Entryway",
    "123": "Yusnaan Palace Ground Floor",
    "124": "Yusnaan Augur's Quarter",
    "125": "Yusnaan Augur's Quarter",
    "132": "Yusnaan Palace",
    "201": "Wildlands - Canopus Village",
    "202": "Wildlands Station",
    "205": "Wildlands - Aryas Village",
    "237": "Wildlands - Moogle Village",
    "240": "Wildlands - Jagd Village",
    "250": "Wildlands - Poltae",
    "302": "Dead Dunes - Ruins North Gate",
    "305": "Dead Dunes - GOTC Shrine",
    "307": "Dead Dunes - Ruffian",
    "310": "Dead Dunes - Dry Floodlands Shrine",
    "316": "Dead Dunes - Ruffian Building",
    "350": "Dead Dunes - Parandus Room",
    "623": "Wildlands - Temple of the Goddess",
    "665": "Luxerion - God's Sanctum",
}


def catalog(root):
    groups, paths = {}, {}
    for path in sorted(root.rglob("*.phb")):
        match = re.fullmatch(r"(.+)_([cdefiLw])(\d*)", path.stem)
        if not match or not path.resolve().is_relative_to(root):
            continue
        prefix, layer, number = match.groups()
        key = (path.parent, prefix, number)
        group = groups.setdefault(key, dict(name=f"{prefix} · P{number}", folder=str(path.parent.relative_to(root)), files=[]))
        if number in LOCATIONS:
            group["reference"] = LOCATIONS[number]
        url = f"/mesh/{len(paths)}"
        paths[url] = path
        group["files"].append(dict(url=url, layer=layer))
    return list(groups.values()), paths


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Host") not in {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}:
            return self.send_error(403)
        name = self.path[1:] or "index.html"
        try:
            if name in STATIC:
                mime, data = STATIC[name], (HERE / name).read_bytes()
            elif name == "maps":
                mime, data = "application/json", json.dumps(self.server.maps).encode()
            elif self.path in self.server.paths:
                mime, data = "application/octet-stream", self.server.paths[self.path].read_bytes()
            else:
                return self.send_error(404)
        except OSError:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=SETUP, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path, help="Folder containing decompiled .phb files (searched recursively)")
    parser.add_argument("--port", type=int, default=8731)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if not args.folder.is_dir():
        parser.error(f"Map folder not found: {args.folder}\n{SETUP}")
    maps, paths = catalog(args.folder.resolve())
    if not maps:
        parser.error(f"No supported .phb files found in {args.folder}\n{SETUP}")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.maps, server.paths = maps, paths
    url = f"http://127.0.0.1:{server.server_port}/"
    print(f"{len(server.maps)} map groups · {url}", flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    server.serve_forever()
