import { execFileSync, spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "fsm-consumer-"))
const read = (file) => readFileSync(file, "utf8")
const write = (name, body) => writeFileSync(join(dir, name), body)
// Instantiations for benchmarks/types.ts, about 3% above the measured counts.
const budgets = { ts5: 17900, ts6: 17900, typescript: 17400 }
const run = (binary, args) => execFileSync(binary, args, { cwd: dir, stdio: "inherit" })

try {
  execFileSync("pnpm", ["pack", "--pack-destination", dir])
  const file = readdirSync(dir).find((name) => name.endsWith(".tgz"))
  write("package.json", JSON.stringify({ name: "consumer", private: true, type: "module" }))
  run("npm", ["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", "./" + file])
  // The consumer provides its own validators and optional framework peers.
  mkdirSync(join(dir, "node_modules/@types"), { recursive: true })
  for (const peer of ["react", "@types/react", "vue", "solid-js", "svelte", "valibot", "zod"]) {
    symlinkSync(resolve("node_modules", peer), join(dir, "node_modules", peer), "dir")
  }
  const consumerSource = (file) =>
    read(file)
      .replaceAll("../src/index.js", "@local/fsm")
      .replace(/\.\.\/src\/(react|solid|vue|svelte|output|wait|batch)\.js/g, "@local/fsm/$1")
      .replaceAll("../src/verify.js", "@local/fsm/verify")
      .replaceAll("../src/persist.js", "@local/fsm/persist")
      .replaceAll("../examples/", "./")
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        target: "ES2022",
        module: "NodeNext",
        jsx: "react-jsx",
        declaration: true,
        outDir: "lib",
        types: [],
      },
      include: ["*.ts", "*.tsx", "requests"],
    }),
  )
  for (const name of readdirSync("examples").filter((name) => /\.tsx?$/.test(name))) {
    write(name, consumerSource("examples/" + name))
  }
  // Compile every model against the installed declarations, then execute only the tarball runtime.
  mkdirSync(join(dir, "corpus"))
  for (const name of readdirSync("corpus").filter((name) => name.endsWith(".ts"))) {
    write(
      "corpus/" + name,
      read("corpus/" + name)
        .replaceAll("../src/index.js", "@local/fsm")
        .replaceAll("../src/output.js", "@local/fsm/output")
        .replaceAll("../examples/", "../"),
    )
  }
  write(
    "check-corpus.mjs",
    `
    import assert from "node:assert/strict"
    import {corpus} from "./lib/corpus/index.js"
    let runs=0,rows=0
    for(const example of corpus) for(const run of example.runs){
      runs++
      rows+=run.rows
      for(const frame of run.play())for(const {actual,expected,field} of frame.checks){
        assert.deepStrictEqual(actual,expected,example.path+" / "+run.name+" / "+field)
      }
    }
    const index=${read("corpus/source.json")}
    const counts=Object.values(index).flatMap(entry=>Object.values(entry.runs))
    assert.deepStrictEqual([corpus.length,runs,rows],[Object.keys(index).length,counts.length,counts.reduce((sum,n)=>sum+n,0)])
    console.log("Packed corpus",corpus.length,"cases,",runs,"runs,",rows,"observations")
  `,
  )
  mkdirSync(join(dir, "requests"))
  for (const name of readdirSync("experiment")) {
    if (/\.tsx?$/.test(name) && !name.includes(".test."))
      write("requests/" + name, read("experiment/" + name))
  }
  write("request.ts", read("benchmarks/request.ts"))
  write("contracts.ts", consumerSource("tests/contracts.ts"))
  write("compatibility.ts", consumerSource("tests/compatibility.ts"))
  write("adapter-contracts.ts", consumerSource("tests/adapter-contracts.ts"))
  write("work-contracts.ts", consumerSource("tests/work-contracts.ts"))
  write(
    "consumer.ts",
    `
    import "./corpus/index.js"
    import {searchBox} from "./search.js"
    import {drafts} from "./auto-save.js"
    import {waitFor} from "@local/fsm/wait"
    import {verify, replay} from "@local/fsm/verify"
    import {snapshot} from "@local/fsm/persist"

    const plan=drafts.plans.find(p=>p.kind==="task")
    if (!plan || plan.name!=="save" || plan.done!=="save.done") throw Error("task plan metadata")
    // @ts-expect-error scheduler entry points are private
    void plan.bind
    // @ts-expect-error the runtime owns service registration
    void plan.manage
    if ("bind" in plan || "manage" in plan) throw Error("public scheduler method")
    const box=searchBox(async query=>[query],()=>{}).start()
    box.at("idle")?.search({query:"lake"})
    const {hits}=await waitFor(box,{tag:"ready",signal:AbortSignal.timeout(1000)})
    if(hits[0]!=="lake") throw Error("wrong response")
    box.stop()
    if(typeof snapshot !== "function") throw Error("missing subpath")
    const report=verify(drafts,{
      events:[{_tag:"edit",draft:"A"},{_tag:"edit",draft:""},"debounce.after","save.done",{_tag:"save.fail",error:"offline"},"retry"],
      goal: s=>s._tag==="idle"
    })
    if(report._tag!=="checked" || report.uncovered.length) throw Error("coverage")
    for (const edge of report.covered) {
      const step=replay(drafts,edge.trace).at(-1)?.step
      if(step?._tag!=="accepted"||step.state._tag!==edge.to||step.kind!==edge.kind) throw Error("replay")
    }
    console.log("Autosave",report.states,"states,",report.steps,"attempts,",report.covered.length,"edges")
  `,
  )
  // Check a second project consuming the declarations emitted by the first one.
  mkdirSync(join(dir, "downstream"))
  write(
    "downstream/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        target: "ES2022",
        module: "NodeNext",
        types: [],
        noEmit: true,
      },
    }),
  )
  const rows = Array.from(
    { length: 320 },
    (_, n) => `s${n}:row({run:"s${(n + 1) % 320}",reset:"idle"})`,
  )
  write(
    "downstream/check.ts",
    `
    import {count,build,booking,suite,release,selected,check,pipeline,run,feedRunner,review} from "../lib/work-contracts.js"
    import * as f from "@local/fsm"
    if (review.hasChild("form")) {
      const sent = review.advance("form", (form) => {
        if (!form.is("draft")) throw Error("expected draft")
        return form.next.send()
      })
      const accepted: "accepted" = sent._tag
      const refusals: readonly "denied"[] = sent.refusals
      // @ts-expect-error the parent's typed refusal survives declaration emit
      const wrong: readonly "busy"[] = sent.refusals
    }
    const text:f.InputOf<typeof count,"loading">="Paris"
    const value:f.DataOf<typeof count,"ready">=count.next.search(text).next["lookup.done"]({value:5}).state.value
    // @ts-expect-error the typed phase receives a string
    count.next.search(10)
    f.actor(build,{tasks:{suite}})
    f.actor(selected,{tasks:{check,sample: async id => id.toUpperCase()}})
    // @ts-expect-error selected checks only accept a known suite
    selected.next.run({ids:["docs"]})
    // @ts-expect-error automatic refusals stay inside the rule chain
    const refused:f.ReasonOf<typeof pipeline>="skip"
    const finished:import("@local/fsm/output").OutputOf<typeof pipeline>={_tag:"finished"}
    void feedRunner
    run.send({_tag:"run",ids:["lint"]})
    run.job("check","lint").resolve(1)
    // @ts-expect-error the simulation still knows the item result type
    run.job("check","lint").resolve("bad")
    f.actor(booking,{tasks:{room:async()=>"ok","room.release":release}})
    import { billing,workspace } from "../lib/contracts.js"
    import {search as city} from "../lib/city.js"
    import {useUpload,usePlayer} from "../lib/adapter-contracts.js"
    const visitCity=city.next.search({city:"Paris"})
    const place:string=visitCity.next["lookup.done"]({value:{place:"Paris"}}).state.place
    // @ts-expect-error a task result must supply the destination
    visitCity.next["lookup.done"]({value:{city:"Paris"}})
    actor(city,{tasks:{lookup:async city=>({place:city.trim()})}})
    // @ts-expect-error a city is required
    city.next.search()
    const upload=useUpload("retry")
    if(upload.is("uploading")){
      upload.actions.cancel()
      upload.children.dialog?.actions.close?.()
      // @ts-expect-error only failed uploads can retry
      upload.actions.retry()
    }
    if(upload.can("cancel"))upload.state.file.trim()
    // @ts-expect-error omitted arms
    upload.match({idle:()=>0})
    const player=usePlayer()
    if(player.can("seek"))player.actions.pause()
    const file=workspace.next.resume().next.close().state._history?.open
    if(file?._tag==="open.draft")file.text.trim()
    const shelf=actor(workspace,{tasks:{sync:async()=>{}}})
    shelf.at("open.new")?.edit({text:"hello"})
    // @ts-expect-error parent outcomes are private
    shelf.attempt("sync.done")
    // @ts-expect-error a nested input still needs text
    shelf.at("open.new")?.edit()
    const entry = billing.next.open({ raw: "25" })
    const charge: number = entry.state.cents
    const receipt: "ready" = entry.state._tag
    // @ts-expect-error a schema transform preserves the input contract across declaration emit
    billing.next.open({ cents: 25 })
    // @ts-expect-error the raw form field never enters the state
    entry.state.raw
    import { paymentMachine } from "../lib/payment.js"
    import { simulate } from "@local/fsm/verify"
    const visit = simulate(paymentMachine)
    visit.job("pay").resolve("challenged")
    // @ts-expect-error a simulated task requires the declared result
    visit.job("pay").resolve("typo")
    import { drafts } from "../lib/auto-save.js"
    import { actor,child,group,machine,state,type TasksOf } from "@local/fsm"
    import { useEditors, useDocument } from "../lib/adapter-contracts.js"
    import { editor as editorModel, openEditor, open, pages } from "../lib/editor.js"
    import { openCheckout } from "../lib/checkout.js"
    import {socket} from "../lib/socket.js"
    import {store} from "../lib/socket-store.js"
    const session = simulate(socket)
    session.children.reader?.send({_tag:"finish",bytes:3})
    // @ts-expect-error a joined child's action keeps its payload across declaration emit
    session.children.writer?.send({_tag:"finish",bytes:"3"})
    const savedSocket = store.restore("")
    if(savedSocket._tag==="ok"){
      actor(socket,{restore:savedSocket.value})
      f.position(socket,{restore:savedSocket.value})
    }
    // @ts-expect-error a codec only captures its own model
    store.save(openCheckout())
    const order = openCheckout()
    import {waitFor} from "@local/fsm/wait"
    const approved: Promise<{amount:number}> = waitFor(order.children.approval!, "approved")
    // @ts-expect-error a child cannot wait for a parent state
    waitFor(order.children.approval!, "paid")
    order.children.approval?.at("asking")?.approve({amount:42})
    // @ts-expect-error a child approval needs a number across declaration emit
    order.children.approval?.at("asking")?.approve({amount:"42"})
    // @ts-expect-error even downstream callers cannot send the private reply
    order.attempt({_tag:"approval.done.approved",amount:42})
    const layout = machine("writing", group(pages, { draft: child(drafts) }).states)
    const { children } = useDocument()
    children.draft?.actions.edit({draft:"downstream"})
    // @ts-expect-error a child view cannot finish a task
    children.draft?.actions["save.done"]()
    // @ts-expect-error consumers only see the declared names
    children.missing
    // @ts-expect-error a parent needs the draft service even across declaration emit
    actor(editorModel)
    const screen = openEditor(async () => {})
    const editor = useEditors(screen.children.draft!)[0]!
    const parent = actor(layout, {children:{draft:{tasks:{save:async()=>{}}}}}).start()
    const shared = parent.children.draft
    if (shared) useEditors(shared)
    shared?.at("idle")?.edit({draft:"hi"})
    // @ts-expect-error a child imported from another package still hides task outcomes
    shared?.attempt("save.done")
    parent.stop()
    if (open.matches(screen.get())) screen.at("writing")?.close()
    editor.actions.edit({ draft: "hi" })
    // @ts-expect-error a second consumer still cannot forge the completion of a save
    editor.actions["save.done"]()
    // @ts-expect-error retry is available only after failure
    editor.actions.retry()
    const bank = paymentMachine.next.pay({ invoice: "I" })
    const exact: "confirming" = bank.next["pay.done"]({value:"challenged"}).state._tag
    const service:TasksOf<typeof paymentMachine>["pay"] = async invoice => invoice.trim() ? "paid":"challenged"
    // @ts-expect-error a second consumer still needs an invoice
    paymentMachine.next.pay()
    const editing=drafts.next.edit({draft:"A"})
    const edited:string=editing.state.draft
    const saving=editing.next["debounce.after"]()
    const queued:string | undefined=saving.next.edit({draft:"B"}).state.queued
    // @ts-expect-error a queued edit needs the same text as the initial edit
    saving.next.edit({draft:42})
    // @ts-expect-error retry reads the draft from the failed state
    saving.next["save.fail"]({error:"offline"}).next.retry({draft:"late"})
    const row=state<{id:string}>()
    const m=machine("idle",{idle:{start:"s0"},${rows.join(",")}})
    const next:"s1"=m.next.start({id:"a"}).next.run({id:"b"}).state._tag
    import {
      explicitBareChild,
      explicitDataChild,
      explicitTask,
      explicitAuto,
      exportedNext,
      exportedStep,
      exportedDataStep,
      exportedJoin,
      exportedHistory,
      exportedHistoryStep,
      exportedTaskStep,
    } from "../lib/compatibility.js"
    const backTag: "a" = exportedNext.back().next.go().state._tag
    // @ts-expect-error recursive cursor stays typed across declaration emit
    exportedStep.next.back().next.go().next.missing()
    const startedId: number = exportedDataStep.state.id
    // @ts-expect-error data step cursor stays typed across declaration emit
    exportedDataStep.next.missing()
    const taskValue: number = exportedTaskStep.next["run.done"]({ value: 42 }).state.value
    // @ts-expect-error task cursor enforces result type across declaration emit
    exportedTaskStep.next["run.done"]({ value: "bad" })
    if (exportedHistoryStep.state._tag === "open.draft") exportedHistoryStep.state.text.trim()
    void [
      explicitBareChild,
      explicitDataChild,
      explicitTask,
      explicitAuto,
      exportedJoin,
      exportedHistory,
      backTag,
      startedId,
      taskValue,
    ]
  `,
  )
  mkdirSync(join(dir, "loose"))
  write(
    "loose/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        strictFunctionTypes: false,
        target: "ES2022",
        module: "NodeNext",
        noEmit: true,
        types: [],
      },
    }),
  )
  write(
    "loose/check.ts",
    `
    import type * as f from "@local/fsm"
    type A = { readonly _tag: "a" }
    type B = { readonly _tag: "b" }
    declare const narrowChild: f.ChildRef<A, A | B, {}, A, "r1">
    const widerChild: f.ChildRef<A | B, A, {}, A | B, "r1" | "r2"> = narrowChild
    void widerChild
  `,
  )
  mkdirSync(join(dir, "types"))
  write("types/tsconfig.json", read(join(dir, "downstream/tsconfig.json")))
  write("types/search.ts", read("benchmarks/types.ts"))
  mkdirSync(join(dir, "diagnostics"))
  write("diagnostics/tsconfig.json", read(join(dir, "downstream/tsconfig.json")))
  write(
    "diagnostics/wrong.ts",
    `
    import { machine, state, stay, task, to, type Cases } from "@local/fsm"
    machine("idle",{idle:{pay:"pyaing"},paying:{}})
    machine<{state:Cases<{idle:void;paid:{amount:number}}>;event:Cases<{charge:void}>}>()({
      initial:"idle", states:{idle:{charge:"paid"},paid:{}}
    })
    const query=state<{query:string}>()
    machine("idle",{
      idle:{search:"loading"},
      loading:query({
        search:stay((_,{query}:{query:string})=>({query})),
        lookup:task<string>()({done:to("ready",({query},hit)=>({query,hit})),fail:"idle"}),
      }),
      ready:state<{query:string;hit:string}>()({}),
    })
  `,
  )
  const docFiles = [
    "README.md",
    ...readdirSync("docs")
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => "docs/" + name),
  ]
  const snippets = []
  let components = 0
  for (const doc of docFiles) {
    const markdown = read(doc)
    for (const [, source] of markdown.matchAll(/```ts\n([\s\S]*?)```/g)) {
      const name = "snippet" + snippets.length
      write(name + ".ts", source)
      snippets.push(name)
    }
    for (const [, source] of markdown.matchAll(/```tsx\n([\s\S]*?)```/g)) {
      write("component" + components++ + ".tsx", source)
    }
  }
  if (!snippets.length) throw Error("No TypeScript examples found in docs")
  for (const compiler of ["ts5", "ts6", "typescript"]) {
    const tsc = resolve("node_modules", compiler, "bin/tsc")
    run(process.execPath, [tsc, "--version"])
    run(process.execPath, [tsc, "--project", "."])
    const emitted = read(join(dir, "lib/compatibility.d.ts"))
    if (/\/\*elided\*\/|\bany\b/.test(emitted)) {
      throw Error("Unexpected elided/any in compatibility.d.ts:\n" + emitted)
    }
    run(process.execPath, [tsc, "--project", "downstream"])
    run(process.execPath, [tsc, "--project", "loose"])
    // Parallel checkers repeat work, so TypeScript 7 counts with one.
    const serial = compiler === "typescript" ? ["--singleThreaded"] : []
    const cost = execFileSync(
      process.execPath,
      [tsc, "--project", "types", "--skipLibCheck", "--extendedDiagnostics", ...serial],
      { cwd: dir, encoding: "utf8" },
    )
    const count = Number(/Instantiations:\s+(\d+)/.exec(cost)?.[1])
    console.log("Search workflow", count, "type instantiations")
    if (!(count <= budgets[compiler]))
      throw Error(count + " type instantiations exceed " + budgets[compiler] + " on " + compiler)
    const bad = spawnSync(process.execPath, [tsc, "--project", "diagnostics", "--pretty", "false"], {
      cwd: dir,
      encoding: "utf8",
    })
    if (
      bad.status === 0 ||
      !/Unknown destination.*pyaing.*at idle.pay/.test(bad.stdout) ||
      !bad.stdout.includes("Check input and destination fields at idle.charge") ||
      !bad.stdout.includes("Declare input or key at loading.lookup. Its state can change while it runs")
    ) {
      throw Error("Missing edge diagnostic: " + bad.stdout + bad.stderr)
    }
    console.log("Downstream declarations, 320-state workflow and targeted diagnostics passed")
    run(process.execPath, ["lib/consumer.js"])
    run(process.execPath, ["check-corpus.mjs"])
    for (const name of snippets) run(process.execPath, ["lib/" + name + ".js"])
    console.log("Declarations, negative cases and", snippets.length + components, "doc examples passed")
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
