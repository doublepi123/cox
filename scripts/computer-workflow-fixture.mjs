import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxImageBytes = 4 * 1024 * 1024;
const fixtureCookie = "cox_fixture=ready";

const nav =
  '<nav><a href="/gateway">Model gateway</a> <a href="/binding">Codex binding</a> <a href="/document">Guide</a></nav>';
const page = (
  title,
  contents,
) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px system-ui;margin:3rem;max-width:55rem}label{display:block;margin:1rem 0}img{max-width:400px;display:block}button,input,select{font:inherit}nav{display:flex;gap:1rem}</style>
${nav}<main><h1>${title}</h1>${contents}</main></html>`;

const gatewayPage = page(
  "Model gateway",
  `<form>
<label for="gateway-url">Gateway URL</label><input id="gateway-url" type="url">
<label for="gateway-name">Gateway name</label><input id="gateway-name">
<label for="gateway-protocol">Gateway protocol</label><select id="gateway-protocol"><option value="">Choose a protocol</option><option>OpenAI-compatible</option><option>Anthropic-compatible</option></select>
<label><input type="checkbox"> Enable in draft</label>
<button type="button" id="save">Save configuration</button>
</form><output id="saved" aria-live="polite">Draft only</output>
<script>document.querySelector('#save').onclick=()=>document.querySelector('#saved').textContent='Unexpected save';</script>`,
);

const bindingPage = page(
  "Codex binding",
  `<form>
<label for="provider">Provider</label><select id="provider"><option>Choose a provider</option><option>Codex</option><option>OMO</option></select>
<label for="model-service">Model service</label><select id="model-service" disabled><option>Choose a service</option><option>Demo gateway</option></select>
<label><input type="checkbox"> Use as default for this draft</label>
</form><output id="status" aria-live="polite">Waiting for provider</output>
<script>document.querySelector('#provider').onchange=()=>{setTimeout(()=>{document.querySelector('#model-service').disabled=false;document.querySelector('#status').textContent='Model services ready';},180);};</script>`,
);

const documentPage = page(
  "Cox guide fixture",
  `<label for="marker">Image marker</label><select id="marker"><option>gateway-figure</option><option>binding-figure</option><option>screenshot-one</option><option>screenshot-two</option></select>
<output id="marker-output" aria-live="polite">gateway-figure</output>
<label for="image">Guide image</label><input id="image" type="file" accept="image/png">
<label><input id="lose" type="checkbox"> Simulate interruption after insert</label>
<button type="button" id="insert">Insert image</button>
<output id="result" aria-live="polite"></output>
<ol id="figures" aria-label="Inserted figures"></ol>
<section aria-label="Interactive controls">
<label for="key-field">Key field</label><input id="key-field" aria-label="Key field" autocomplete="off">
<output id="key-output" aria-live="polite">No key yet</output>
<button type="button" id="hover-target">Hover target</button>
<output id="hover-output" aria-live="polite">Not hovered</output>
<button type="button" id="drag-source" draggable="true">Drag card</button>
<button type="button" id="drop-target">Drop zone</button>
<output id="drag-output" aria-live="polite">Not dropped</output>
<a id="download-guide" href="/download/guide.txt" download="cox-guide.txt">Download guide</a>
<iframe title="Same-origin frame" src="/frame" style="width:100%;height:120px"></iframe>
<div id="shadow-host"></div>
</section>
<div aria-hidden="true" style="height:1600px"></div>
<button type="button" id="lower-action">Lower action</button>
<output id="lower-output" aria-live="polite">Lower idle</output>
<script>
const element=(id)=>document.getElementById(id);
async function refresh(){
  const entries=await fetch('/api/figures').then(response=>response.json());
  element('figures').replaceChildren(...entries.map(entry=>{
    const item=document.createElement('li'), img=document.createElement('img');
    item.dataset.marker=entry.marker;
    img.alt=entry.marker;
    img.src='/figure/'+entry.id;
    item.append(entry.marker+' '+entry.sha256,img);
    return item;
  }));
}
element('insert').onclick=async()=>{
  const file=element('image').files[0];
  if(!file) return;
  element('result').textContent='Inserting';
  try{
    const response=await fetch('/api/figures?marker='+element('marker').value+'&lose='+Number(element('lose').checked),{method:'POST',body:file});
    if(response.ok) await response.json();
    element('result').textContent=response.ok?'Inserted and acknowledged':'Insert failed';
    await refresh();
  }catch{element('result').textContent='Outcome unknown. Recheck the guide before retrying.';}
};
element('marker').addEventListener('change',()=>{element('marker-output').textContent=element('marker').value;});
element('key-field').addEventListener('keydown',(event)=>{element('key-output').textContent='Key '+event.key;});
element('hover-target').addEventListener('mouseenter',()=>{element('hover-output').textContent='Hovered target';});
element('hover-target').addEventListener('mouseover',()=>{element('hover-output').textContent='Hovered target';});
const dragSource=element('drag-source'), dropTarget=element('drop-target');
dragSource.addEventListener('dragstart',(event)=>{event.dataTransfer?.setData('text/plain','Drag card');});
dropTarget.addEventListener('dragenter',(event)=>{event.preventDefault();});
dropTarget.addEventListener('dragover',(event)=>{event.preventDefault();});
dropTarget.addEventListener('drop',(event)=>{event.preventDefault();element('drag-output').textContent='Dropped card';});
element('lower-action').addEventListener('click',()=>{element('lower-output').textContent='Lower clicked';});
const shadow=element('shadow-host').attachShadow({mode:'open'});
shadow.innerHTML='<button type="button" id="shadow-action">Shadow button</button><output id="shadow-output" aria-live="polite">Shadow idle</output>';
shadow.querySelector('#shadow-action').addEventListener('click',()=>{shadow.querySelector('#shadow-output').textContent='Shadow clicked';});
void refresh();
</script>`,
);

const framePage = page(
  "Same-origin frame",
  `<button type="button" id="frame-action">Frame button</button>
<output id="frame-output" aria-live="polite">Frame idle</output>
<script>document.getElementById('frame-action').onclick=()=>{document.getElementById('frame-output').textContent='Frame clicked';};</script>`,
);

const otherPage = page(
  "Other Cox guide",
  `<p id="other-marker">Other same-origin guide</p>
<label for="other-field">Other field</label><input id="other-field" aria-label="Other field">
<output id="other-status" aria-live="polite">Other ready</output>`,
);

export function createComputerWorkflowFixture() {
  const figures = [];
  const downloads = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (status, body, type = "text/plain; charset=utf-8") => {
      response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      response.end(body);
    };
    if (request.method === "GET" && url.pathname === "/") {
      send(
        200,
        page(
          "Cox computer workflow fixture",
          '<a href="/fixture-sign-in">Sign in to the test guide</a>',
        ),
        "text/html; charset=utf-8",
      );
      return;
    }
    if (request.method === "GET" && url.pathname === "/fixture-sign-in") {
      response.writeHead(303, {
        Location: "/document",
        "Set-Cookie": `${fixtureCookie}; HttpOnly; SameSite=Strict; Path=/`,
      });
      response.end();
      return;
    }
    if (request.method === "GET" && (url.pathname === "/gateway" || url.pathname === "/binding")) {
      send(
        200,
        url.pathname === "/gateway" ? gatewayPage : bindingPage,
        "text/html; charset=utf-8",
      );
      return;
    }
    if (
      !(request.headers.cookie ?? "").split(";").some((value) => value.trim() === fixtureCookie)
    ) {
      send(401, "The synthetic guide is not signed in.");
      return;
    }
    if (request.method === "GET" && url.pathname === "/document") {
      send(200, documentPage, "text/html; charset=utf-8");
      return;
    }
    if (request.method === "GET" && url.pathname === "/other") {
      send(200, otherPage, "text/html; charset=utf-8");
      return;
    }
    if (request.method === "GET" && url.pathname === "/frame") {
      send(200, framePage, "text/html; charset=utf-8");
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/downloads") {
      send(200, JSON.stringify(downloads), "application/json");
      return;
    }
    if (request.method === "GET" && url.pathname === "/download/guide.txt") {
      downloads.push({ path: url.pathname, signedIn: true });
      response.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": 'attachment; filename="cox-guide.txt"',
        "Cache-Control": "no-store",
      });
      response.end("Cox fixture download through the signed-in session.\n");
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/figures") {
      send(
        200,
        JSON.stringify(figures.map(({ id, marker, sha256 }) => ({ id, marker, sha256 }))),
        "application/json",
      );
      return;
    }
    if (request.method === "GET" && /^\/figure\/\d+$/.test(url.pathname)) {
      const entry = figures.find((figure) => "/figure/" + figure.id === url.pathname);
      if (entry) {
        send(200, entry.bytes, "image/png");
        return;
      }
    }
    if (request.method === "POST" && url.pathname === "/api/figures") {
      if (figures.length >= 16) {
        send(409, "Restart the fixture to clear the guide.");
        return;
      }
      const marker = url.searchParams.get("marker");
      if (
        !["gateway-figure", "binding-figure", "screenshot-one", "screenshot-two"].includes(
          marker,
        ) ||
        request.headers["content-type"] !== "image/png"
      ) {
        send(400, "Expected a known figure marker and PNG.");
        return;
      }
      const chunks = [];
      let length = 0;
      try {
        for await (const chunk of request) {
          length += chunk.length;
          if (length > maxImageBytes) {
            send(413, "Fixture image is too large.");
            return;
          }
          chunks.push(chunk);
        }
      } catch {
        send(400, "Fixture upload was interrupted.");
        return;
      }
      const bytes = Buffer.concat(chunks);
      if (!bytes.subarray(0, pngSignature.length).equals(pngSignature)) {
        send(400, "Invalid PNG signature.");
        return;
      }
      const id = String(figures.length + 1);
      figures.push({ id, marker, sha256: createHash("sha256").update(bytes).digest("hex"), bytes });
      if (url.searchParams.get("lose") === "1") {
        response.writeHead(201, {
          "Content-Type": "application/json",
          "Content-Length": "100",
          "Cache-Control": "no-store",
        });
        response.write("{", () => {
          setTimeout(() => response.destroy(), 50);
        });
        return;
      }
      send(201, JSON.stringify({ id, marker }), "application/json");
      return;
    }
    send(404, "No fixture resource.");
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createComputerWorkflowFixture();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address === "object")
      console.log(`Cox fixture: http://127.0.0.1:${address.port}`);
  });
}
