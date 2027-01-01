# LR Collision Explorer

## Preparing map data

Use **Nova Chrysalia** to decompile the map data from this folder in your Steam library:

`steamapps\common\LIGHTNING RETURNS FINAL FANTASY XIII\weiss_data\scene\lay`

The explorer reads extracted `.phb` files, not the original game archives.

## Starting the explorer

Install Python 3.10+ and use a WebGL browser. Drag the extracted map folder
onto `Start.cmd` or pass its path in PowerShell:

```powershell
.\Start.cmd "C:\path\to\wpk_dumps"
```

There is no default map folder. The explorer searches the supplied folder and
its subfolders. Running `Start.cmd` without a path displays setup instructions.
The server is local to 127.0.0.1:8731; close it with Ctrl+C. No game files are changed.
Restart to refresh the catalog. Three.js r160 and OrbitControls are bundled
under the MIT license in THREE-LICENSE.txt.

## Inspecting a map

Use **Reload map** to frame the current map's floor again without losing
search results. **Page Down** and **Page Up** move to the next or previous
map in the dropdown. Known locations such as Dead Dunes - Ruffian appear
beside the map codename. Press **F** to search by codename or location.
Up and Down move through matches, Enter opens the highlighted map, and Esc cancels.
Press **J** to search the current jump results by ID. Enter selects the
highlighted jump and places the camera behind the launch, facing the destination.
White is launch, pink is the heading reference at level range,
and purple ends at first contact. The overlay shows through surfaces. Rotate
or enable wireframe to inspect depth.

For your own route, click **Pick launch → aim**, then two points on visible
geometry. The second point measures separation and defines direction, not
speed or range. Native coordinates are Y-up; Noesis multiplies them by 100.
Triangle numbers are zero-based per layer. Layer names are interpretations.

## Interpreting scans

Local search uses the orbit target, not the camera. Double-click a surface
to move the target. Search samples both sides of steep triangles, looks down
for an `f` or `i` launch, and tests a low straight path against `c` and `w`
walls only. Stairs can obstruct flight but never count as the barrier.
The search follows joined wall triangles uphill and across flat caps in the
vertical plane of travel. The arc must clear and pass the local crest.

**Advanced search** is on by default for local, whole-map and batch searches.
It also looks for high points on floors and stairs, tests headings every 15°,
then tries nearby takeoffs and 5° heading adjustments for promising routes.
Nearby jumps that contact different triangles are kept separate. Uncheck it
for a faster search using only wall-based launch samples.

All candidates on the active map appear as cyan arcs, including results
beyond the first page. Click an arc to highlight it and inspect its number
and coordinates in Jump Envelope without moving the camera. Clicking a list
entry also moves the camera. **Clear** or **C** removes the highlight; **Show jumps
on map** toggles the background arcs. After a batch search, switch maps to
see each map's results. CSV exports all results that pass the current filter.

**Hide jumps reachable on foot** is on by default. It removes jumps with a
detected walking route from the arcs, list and CSV. Toggle it without
rescanning; jump numbers stay the same. The search connects sampled floor and stair surfaces across the
map, including overlaps within 0.26 units of elevation, and checks for walls
along each connection. A wall beside the path does not split a walkable
surface; the route is blocked only when the centre line hits a wall or both
sides are closed. It uses the predicted exit for slides onto floors.
Open-at-range jumps use the first walkable floor under the end point.
Open edges and jumps without a known walking destination remain visible.
This is a geometry estimate: narrow paths may be missed and progression
gates or other game state can make a detected route unusable.

The test samples a rounded footprint along `y = y0 + 4h t(1−t)` until first
contact or return to launch height. The trial radius of 0.25 uses five paths
across a width of 0.50. End coordinates describe the centre path at contact;
the face can be touched by a side probe. “Open at range” is not proof of a
landing or escape. When an open jump clears its range still in the air and
the continued fall reaches walkable ground, the same parabola keeps falling
forward until that landing. If the descent never meets ground, the arc stops
at max range.

“Slope contact” requires a descending jump and a downhill exit. The explorer
checks the forward direction, the initial slope's steepest descent, and a
blend of both. It samples the terrain every 0.125 units for up to 12 units,
checking the body width and an estimated 1.7 units of headroom. A route must
clear the wall onto walkable ground or an open edge. **Open edge** means no
support was detected within the probe depth, not a guaranteed safe landing.
The arc and end coordinates still stop at first contact; the predicted exit
appears separately in Jump Envelope and the CSV `slideExit` field.

This is not a full capsule simulation. Narrow features between samples, curved
slides, airborne head clearance, jump timing, frame rate, glide and progression
flags can still affect results.

Optional regression test: with Edge, Python Playwright, Pillow, and the default
server running, run `py -3 smoke.py`.

## Credits

Thanks to **Joschka** from the [FFXIII modding community](https://discord.gg/SVTXMX4EV)
for creating the original Noesis PHB plugin (`fmt_phb.py`). His work on the
PHB format served as the reference for this explorer’s standalone JavaScript parser.
