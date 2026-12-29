import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"

import { bundle } from "./bundle.mjs"

const imports = `
  import * as f from "@understudy-build/fsm"
  import * as c from "@understudy-build/fsm/compose"
`
const toggle = 'const m=f.machine("off",{off:{flip:"on"},on:{flip:"off"}});'
const many = (make) => `const keep=(n)=>Array.from({length:n},()=>{${make}});`
const count = 2_000

// Each `keep` returns whatever has to stay in memory for n of them.
const subjects = {
  "A machine": many(toggle + "return m"),
  "An actor": toggle + many("return f.actor(m)"),
  // A component subscribes and reads the view, which binds the sends of the current state.
  "An actor on a screen":
    toggle + many("const a=f.actor(m);a.subscribe(()=>a.view);a.view.send.flip();return a"),
  "An actor with a running task":
    // A request holds the callbacks of its promise until it replies.
    'const m=f.machine("busy",{busy:{read:f.task({done:"busy",fail:"busy"})}});const replies=[];' +
    many(
      "const a=f.actor(m,{tasks:{read:()=>new Promise(r=>replies.push(r))}});a.subscribe(()=>{});return a",
    ),
  "An actor with a running timer":
    'const m=f.machine("on",{on:{expire:f.after(6e7,"off")},off:{}});' +
    many("const a=f.actor(m);a.subscribe(()=>{});return a"),
  "An actor with 8 regions":
    toggle +
    'const p=f.machine("on",{on:c.parallel(Object.fromEntries(Array.from({length:8},(_,i)=>["r"+i,m])))});' +
    many("return f.actor(p)"),
  "One of many children":
    toggle +
    'const keep=(n)=>f.actor(f.machine({state:"open",data:{ids:Array.from({length:n},(_,i)=>i)}},{open:f.on(f.data,{items:c.child(m).each("ids",{})})}));',
}

const weigh = `
  // The first ones also pay for what V8 compiles and what the library shares.
  keep(${count});
  await new Promise((done)=>setTimeout(done));
  const heap=()=>{for(let i=0;i<4;i++)gc();return process.memoryUsage().heapUsed};
  const before=heap();
  globalThis.kept=keep(${count});
  await new Promise((done)=>setTimeout(done));
  console.log((heap()-before)/${count});
  process.exit();
`

/** The bytes that one of each subject keeps on the heap, in a production build of \`root\`. */
export async function memory(root = ".") {
  const results = {}
  for (const [name, source] of Object.entries(subjects)) {
    const { code } = await bundle(imports + source + weigh, { root })
    const output = execFileSync(process.execPath, ["--expose-gc", "--input-type=module"], {
      input: code,
      encoding: "utf8",
    })
    const bytes = Number(output)
    assert(bytes > 0, name)
    results[name] = bytes
  }
  return results
}

if (import.meta.main) console.log(await memory(process.argv[2]))
