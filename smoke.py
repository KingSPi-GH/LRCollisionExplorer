"""Optional integration check: requires Playwright, Edge and the local server."""
from playwright.sync_api import sync_playwright
import csv
import math
import sys

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="msedge", args=["--enable-unsafe-swiftshader"])
    page = browser.new_page(viewport={"width": 1300, "height": 800})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: print(m.text[:200]) if m.type == 'error' else None)
    page.set_default_timeout(12000)
    page.goto("http://127.0.0.1:8731/")
    print(page.locator("#hud").inner_text(), errors)
    page.wait_for_function("document.querySelector('#stats').textContent.includes('P307')")
    checks = page.evaluate("""async () => {
        const {World,trace,scan} = await import('/physics.js');
        const {Vector3:V,BufferGeometry,Float32BufferAttribute} = await import('/three.js');
        // Extrude each XY profile along Z, splitting every quad into triangles.
        function strip(profile,z0=-3,z1=3) {
          const positions=[],indices=[];
          for(const [x,y] of profile) {
            const i=positions.length/3;
            positions.push(x,y,z0,x,y,z1);
            if(i)indices.push(i-2,i-1,i,i-1,i+1,i);
          }
          const g=new BufferGeometry();
          g.setAttribute('position',new Float32BufferAttribute(positions,3));
          return g.setIndex(indices);
        }
        const floor=['f',strip([[-12,0],[12,0]])];
        const wall=['w',strip([[0,0],[0,1],[0,2]])];
        const stairs=['i',wall[1]];
        const tall=['c',strip([[0,2],[0,3],[.3,6]])];
        const cap=['c',strip([[0,2],[1,2],[10,2]])];
        const narrow=['w',strip([[0,0],[0,7]],.1,.18)];
        const params={height:4.45,range:9,radius:.25};
        const search=(...faces)=>scan(new World([floor,...faces]),params).length;
        const probe=radius=>trace(new World([floor,narrow]),new V(-4,0,0),
          new V(1,0,0),{...params,radius}).kind;
        const ramp=['c',strip([[1,4],[5,2]])];
        const ceiling=['w',strip([[4,3.8],[5,3.8]])];
        const post=['c',strip([[4,2],[4,5]],.1,.2)];
        const slide=(...layers)=>trace(new World([ramp,...layers]),new V(-4,0,0),
          new V(1,0,0),params).slide;
        return {short:search(wall),stairs:search(stairs),tall:search(wall,tall),
          floor:slide(floor),edge:slide(),ceiling:slide(ceiling),post:slide(post),
          longCap:search(wall,cap),point:probe(0),wide:probe(.25)};
    }""")
    print("Synthetic geometry", checks)
    assert checks["short"] > 0 and checks["stairs"] == checks["tall"] == checks["longCap"] == 0
    assert checks["point"] != "Blocked" and checks["wide"] == "Blocked"
    assert checks["floor"] == "Walkable floor" and checks["edge"] == "Open edge"
    assert checks["ceiling"] is None and checks["post"] is None
    assert page.locator("#trial, #shrine").count() == 0
    slides = page.evaluate("""async () => {
        const {decode}=await import('/phb.js');
        const {World,trace}=await import('/physics.js');
        const {Vector3:V}=await import('/three.js');
        const map=(await (await fetch('/maps')).json()).find(m=>m.name==='b_loc100 · P307');
        const world=new World(await Promise.all(map.files.map(async f=>
          [f.layer,decode(await (await fetch(f.url)).arrayBuffer())])));
        const ground=world.segment(new V(19.01,10.2,-497.574),new V(19.01,9.8,-497.574));
        const settings={height:4.45,range:9,radius:.25};
        const shrine=trace(world,ground.point,new V(Math.sqrt(3)/2,0,-.5),settings);
        const pocket=trace(world,new V(-1.655,3.424,-390.830),new V(.632,0,8.978).normalize(),settings);
        return [shrine,pocket].map(r=>[r.kind,r.contact?.face.id,r.slide]);
    }""")
    print("P307 slide exits:", slides)
    assert slides[0] == ["Slope contact",2083,"Walkable floor"]
    assert slides[1] == ["Blocked",4089,None]
    if len(sys.argv)>1:
        page.screenshot(path=sys.argv[1])
    page.get_by_role("button", name="Reload map").click()
    assert page.is_checked("#advanced")
    assert page.is_checked("#hideWalkable")
    page.uncheck("#hideWalkable")
    for selector in ["#near", "#scan"]:
        previous = page.locator("#status").inner_text()
        page.click(selector)
        page.wait_for_function(
            """previous => {
              const text = document.querySelector('#status').textContent;
              return text !== previous && text.includes('unverified') && !text.includes('Scanning');
            }""",
            arg=previous)
        print(page.locator("#status").inner_text())
        assert page.locator("#arcHint").inner_text().split()[0] == page.locator("#status").inner_text().split()[0]
    # Run the actual whole-map search without seeding the reference position.
    # Match the mound, downstream slope and endpoint, not just a nearby jump.
    with page.expect_download() as download:
        page.click("#export")
    with download.value.path().open(encoding="utf-8", newline="") as file:
        rows = list(csv.DictReader(file))
    def xyz(row, prefix):
        return tuple(float(row[prefix+axis]) for axis in "XYZ")
    shrine = [i for i,row in enumerate(rows,1)
              if row["status"] == "Slope contact" and row["layer"] == "c"
              and row["triangle"] == "2083" and row["slideExit"] == "Walkable floor"
              and math.dist(xyz(row,"start"), (19.010,10.038,-497.574)) < .2
              and math.dist(xyz(row,"end"), (24.875,13.352,-500.960)) < .3]
    print("P307 Shrine discovery:", shrine)
    assert shrine, "Whole-map search missed the Shrine route"
    assert not any(row["layer"]=="c" and row["triangle"]=="4089" and
                   math.dist(xyz(row,"start"),(-1.655,3.424,-390.830)) < .1 for row in rows)
    # Locate a real rendered cyan segment rather than relying on fixed coordinates.
    from io import BytesIO
    from PIL import Image
    image = Image.open(BytesIO(page.locator("canvas").screenshot())).convert("RGB")
    pixel = next((x,y) for y in range(90,image.height-100) for x in range(10,image.width-10)
                 if image.getpixel((x,y)) == (37,237,255))
    page.mouse.click(*pixel)
    assert page.locator("#report").inner_text().startswith("Jump #")
    page.click("#clear")
    page.uncheck("#arcs")
    page.mouse.click(*pixel)
    assert not page.locator("#report").inner_text().startswith("Jump #")
    page.check("#arcs")
    page.locator("#results button").first.click()
    assert page.locator("#report").inner_text().startswith("Jump #1 ·")
    print(page.locator("#report").inner_text())
    page.fill("#height","4.25")
    assert page.locator("#export").is_disabled()
    page.select_option("#maps",label="b_loc100 · P306")
    page.wait_for_function("document.querySelector('#stats').textContent.includes('18,444')")
    result = page.evaluate("""async () => {
        const {decode} = await import('/phb.js');
        const {World, trace, scan} = await import('/physics.js');
        const {Vector3:V} = await import('/three.js');
        const map = (await (await fetch('/maps')).json()).find(m=>m.name==='b_loc100 · P306');
        const world = new World(await Promise.all(map.files.map(async f=>
          [f.layer,decode(await (await fetch(f.url)).arrayBuffer())])));
        const start = new V(-119.22577616457,-13.62888278486,-662.73752140036);
        const dir = new V(.777310218546,0,.629117496295);
        const settings = {height:4.45,range:9,radius:.25,advanced:true};
        const point = trace(world,start,dir,{...settings,radius:0});
        const body = trace(world,start,dir,settings);
        const runs = scan(world,settings);
        return {point:point.kind,id:point.contact?.face.id,body:body.kind,count:runs.length,
          repeated:runs.some(r=>r.start.distanceTo(start)<.01 && r.direction.dot(dir)>.999),
          uphill:runs.some(r=>r.kind==='Slope contact' &&
            r.contact.face.normal.y*r.contact.face.normal.dot(r.direction)<=0)};
    }""")
    print("P306", result)
    assert result["point"] == result["body"] == "Blocked" and result["id"] == 8770
    assert 0 < result["count"] < 1724 and not result["repeated"] and not result["uphill"]
    page.select_option("#maps",label="b_loc100 · P001")
    page.wait_for_function("document.querySelector('#stats').textContent.includes('P001')")
    page.fill("#height","4.45")
    page.click("#scan")
    page.wait_for_function("document.querySelector('#status').textContent.includes('unverified')")
    page.check("#hideWalkable")
    print("P001", page.locator("#status").inner_text())
    example = page.locator("#jump-17")
    assert example.count() == 0
    hidden = int(page.locator("#status").inner_text().split(" · ")[-1].split()[0])
    assert hidden >= 13
    if page.locator("#export").is_enabled():
        with page.expect_download() as filtered:
            page.click("#export")
        with filtered.value.path().open(encoding="utf-8", newline="") as file:
            visible = list(csv.DictReader(file))
        assert visible and all(row["walkingRouteFound"] == "false" for row in visible)
        assert len(visible) == int(page.locator("#arcHint").inner_text().split()[0])
    page.uncheck("#hideWalkable")
    assert "-108.366" in example.inner_text() and "Walkable" in example.inner_text()
    example.click()
    assert "Walking route found" in page.locator("#report").inner_text()
    page.select_option("#maps",label="b_loc100 · P240 · Wildlands - Jagd Village")
    page.wait_for_function("document.querySelector('#stats').textContent.includes('P240')")
    page.click("#scan")
    page.wait_for_function("document.querySelector('#status').textContent.includes('unverified')")
    jagd = page.evaluate("""async () => {
        const {decode}=await import('/phb.js');
        const {World,scan}=await import('/physics.js');
        const {Vector3:V}=await import('/three.js');
        const map=(await (await fetch('/maps')).json()).find(m=>m.name.includes('P240'));
        const world=new World(await Promise.all(map.files.map(async f=>
          [f.layer,decode(await (await fetch(f.url)).arrayBuffer())])));
        const start=new V(-37.342,-15.332,32.906);
        const run=scan(world,{height:4.45,range:9,radius:.25,advanced:true})
          .find(r=>r.start.distanceTo(start)<.01);
        return {kind:run.kind,walkable:!!run.walkable};
    }""")
    print("P240 open jump", jagd)
    assert jagd == {"kind": "Open at range", "walkable": True}
    slope = page.evaluate("""async () => {
        const {decode}=await import('/phb.js');
        const {World,scan}=await import('/physics.js');
        const {Vector3:V}=await import('/three.js');
        const map=(await (await fetch('/maps')).json()).find(m=>m.name.includes('P240'));
        const world=new World(await Promise.all(map.files.map(async f=>
          [f.layer,decode(await (await fetch(f.url)).arrayBuffer())])));
        const start=new V(-42.896,-16.291,14.308);
        const run=scan(world,{height:4.45,range:9,radius:.25,advanced:true})
          .find(r=>r.start.distanceTo(start)<.01);
        return {kind:run.kind,face:run.contact?.face.id,walkable:!!run.walkable};
    }""")
    print("P240 slope jump", slope)
    assert slope == {"kind": "Surface contact", "face": 1162, "walkable": True}
    landing = page.evaluate("""async () => {
        const {decode}=await import('/phb.js');
        const {World,scan,landing}=await import('/physics.js');
        const {Vector3:V}=await import('/three.js');
        const map=(await (await fetch('/maps')).json()).find(m=>m.name.includes('P008'));
        const world=new World(await Promise.all(map.files.map(async f=>
          [f.layer,decode(await (await fetch(f.url)).arrayBuffer())])));
        const start=new V(-100.444,7.540,330.466);
        const run=scan(world,{height:4.45,range:9,radius:.25,advanced:true})
          .find(r=>r.start.distanceTo(start)<.01);
        const land=landing(world,run);
        const tip=run.points.at(-1);
        return {kind:run.kind,tipY:+tip.y.toFixed(3),
          land:land&&[+(land.x.toFixed(3)),+(land.y.toFixed(3)),+(land.z.toFixed(3))],
          airborne:run.points.some(p=>Math.abs(p.y-7.54)<.02 && p.distanceTo(start)>8)};
    }""")
    print("P008 landing", landing)
    assert landing["kind"] == "Open at range" and landing["airborne"]
    assert landing["land"] and landing["tipY"] == landing["land"][1]
    assert landing["land"][1] < 7.54
    voidJump = page.evaluate("""async () => {
        const {decode}=await import('/phb.js');
        const {World,trace}=await import('/physics.js');
        const {Vector3:V}=await import('/three.js');
        const map=(await (await fetch('/maps')).json()).find(m=>m.name.includes('P307'));
        const world=new World(await Promise.all(map.files.map(async f=>
          [f.layer,decode(await (await fetch(f.url)).arrayBuffer())])));
        const start=new V(-24.496,0.939,-411.770);
        const dir=new V(-32.653,0.939,-415.574).sub(start).setY(0).normalize();
        const run=trace(world,start,dir,{height:4.45,range:9,radius:.25});
        const tip=run.points.at(-1);
        return {kind:run.kind,tip:[+(tip.x.toFixed(3)),+(tip.y.toFixed(3)),+(tip.z.toFixed(3))]};
    }""")
    print("P307 void jump", voidJump)
    assert voidJump == {"kind": "Open at range", "tip": [-32.653, 0.939, -415.574]}
    page.select_option("#maps",label="b_loc100 · P307 · Dead Dunes - Ruffian")
    page.wait_for_function("document.querySelector('#stats').textContent.includes('P307')")
    page.locator("canvas").click()
    page.keyboard.press("PageDown")
    page.wait_for_function("document.querySelector('#stats').textContent.includes('P308')")
    page.keyboard.press("PageUp")
    page.wait_for_function("document.querySelector('#stats').textContent.includes('P307')")
    page.locator("#height").focus()
    page.keyboard.press("PageDown")
    assert "P307" in page.locator("#stats").inner_text()
    page.keyboard.press("f")
    assert page.locator("#search").is_hidden()
    page.locator("canvas").click()
    page.keyboard.press("f")
    page.wait_for_selector("#search:not([hidden])")
    page.keyboard.press("Escape")
    assert page.locator("#search").is_hidden()
    assert "P307" in page.locator("#stats").inner_text()
    page.keyboard.press("f")
    page.fill("#mapQuery", "p306")
    page.wait_for_function("document.querySelector('#mapHits button')?.textContent.includes('P306')")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("ArrowUp")
    page.keyboard.press("Enter")
    page.wait_for_function("document.querySelector('#stats').textContent.includes('P306')")
    assert page.locator("#search").is_hidden()
    page.keyboard.press("f")
    page.fill("#mapQuery", "ruffian")
    page.wait_for_function("document.querySelector('#mapHits button')?.textContent.includes('P307')")
    page.keyboard.press("Enter")
    page.wait_for_function("document.querySelector('#stats').textContent.includes('Dead Dunes - Ruffian')")
    page.select_option("#maps",label="b_loc100 · P240 · Wildlands - Jagd Village")
    page.wait_for_function("document.querySelector('#stats').textContent.includes('P240')")
    page.click("#scan")
    page.wait_for_function("document.querySelector('#status').textContent.includes('unverified')")
    page.locator("canvas").click()
    page.keyboard.press("j")
    page.wait_for_selector("#jumpSearch:not([hidden])")
    page.keyboard.press("Escape")
    assert page.locator("#jumpSearch").is_hidden()
    page.keyboard.press("j")
    page.fill("#jumpQuery", "129")
    page.wait_for_function("document.querySelector('#jumpHits button')?.textContent.includes('#129')")
    page.keyboard.press("Enter")
    page.wait_for_function("document.querySelector('#report').innerText.startsWith('Jump #129')")
    assert page.locator("#jumpSearch").is_hidden()
    assert "f #1162" in page.locator("#report").inner_text()
    page.locator("canvas").click()
    page.keyboard.press("c")
    assert page.locator("#report").inner_text() == "Choose two surfaces to measure and test a heading."
    page.locator("#height").focus()
    page.keyboard.press("c")
    assert page.locator("#report").inner_text() == "Choose two surfaces to measure and test a heading."
    assert not errors, errors
    browser.close()
