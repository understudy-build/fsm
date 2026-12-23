export const css = `
:host {
  all: initial;
  color-scheme: light dark;
  --paper: light-dark(#fff, #16181d);
  --sunk: light-dark(#f5f6f8, #1d2027);
  --ink: light-dark(#1c2027, #e6e8ec);
  --sub: light-dark(#5b6472, #9aa3b2);
  --line: light-dark(#d5d9e0, #353a45);
  --wire: light-dark(#a9b1bf, #525a69);
  --accent: light-dark(#0b62d6, #6cb0ff);
  --tint: light-dark(#e4effe, #1c3355);
  --bad: light-dark(#b3261e, #ff8f85);
  --good: light-dark(#1a7340, #6fd392);
  --fig-font: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  --fig-weight: 1.25;
}
* { box-sizing: border-box; }
.root { font: 13px/1.45 system-ui, sans-serif; color: var(--ink); }
.launcher, .panel { position: fixed; z-index: 2147483647; background: var(--paper); }
.launcher { right: 12px; bottom: 12px; box-shadow: 0 2px 10px #0003; }
.panel {
  inset: auto 0 0 0; display: flex; flex-direction: column;
  border-top: 1px solid var(--line); box-shadow: 0 -4px 20px #0002;
}
.sizer { height: 9px; margin: -5px 0 -4px; cursor: ns-resize; touch-action: none; z-index: 1; }
button, input, select, textarea, summary {
  font: inherit; color: inherit; background: var(--paper); border: 1px solid var(--line);
  border-radius: 5px; padding: 3px 9px; min-height: 26px;
}
input, select { padding: 3px 6px; min-width: 0; max-width: 100%; }
button { cursor: pointer; }
button:hover:enabled { background: var(--sunk); }
button:disabled { opacity: .45; cursor: default; }
button[aria-pressed="true"], .write { background: var(--accent); border-color: var(--accent); color: var(--paper); }
button[aria-pressed="true"]:hover:enabled, .write:hover:enabled { background: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 7px 12px; border-bottom: 1px solid var(--line); }
h1, h2, p, ul, ol, dl, dd, pre { margin: 0; padding: 0; }
h1 { font-size: 14px; font-weight: 600; display: flex; gap: 8px; align-items: baseline; white-space: nowrap; min-width: 0; }
h2 { font-size: 12px; font-weight: 600; color: var(--sub); }
.state, .name, .value, .what, pre, dt, .path, .event { font-family: var(--fig-font); font-size: 12px; }
h1 .state { font-weight: 400; color: var(--accent); overflow: hidden; text-overflow: ellipsis; }
.over { font-weight: 400; color: var(--sub); }
.modes, .walk, .zoom { display: flex; }
.modes button, .walk button, .zoom button { border-radius: 0; margin-left: -1px; }
.modes button:first-child, .walk button:first-child, .zoom button:first-child { border-radius: 5px 0 0 5px; margin: 0; }
.modes button:last-child, .walk button:last-child, .zoom button:last-child { border-radius: 0 5px 5px 0; }
.modes button { padding: 3px 14px; }
[data-mode="Simulate"] { --accent: light-dark(#8a4b00, #f2b45c); --tint: light-dark(#fdf0dc, #43300f); }
[data-mode="Simulate"] header { background: var(--tint); }
.menu { position: relative; }
summary { cursor: pointer; list-style: none; }
.menu > div { position: absolute; right: 0; top: 30px; z-index: 2; display: grid; background: var(--paper); border: 1px solid var(--line); border-radius: 5px; box-shadow: 0 4px 14px #0003; }
.menu > div button { border: 0; text-align: left; white-space: nowrap; }
.tools { display: flex; flex-wrap: wrap; gap: 6px; }
.columns { flex: 1; min-height: 0; display: grid; grid-template-columns: 280px minmax(0, 1fr) 320px; }
.side, .middle { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.side:first-child { overflow: auto; border-right: 1px solid var(--line); }
.side:last-child { border-left: 1px solid var(--line); }
.actors, .part { padding: 8px; border-bottom: 1px solid var(--line); }
.actors { max-height: 40%; overflow: auto; flex: none; }
.part:last-child { border: 0; }
.actors h2, .part h2 { padding: 0 6px 4px; }
.part ul { list-style: none; }
.part > .tree, .part > p { padding-left: 6px; }
.form { display: flex; flex-direction: column; align-items: stretch; gap: 6px; padding: 10px 12px 16px; }
.part.form h2, .part.form > p { padding: 0; }
.part.form > .alert { padding: 5px 9px; }
.form > h2:not(:first-child) { margin-top: 8px; }
.form > button { align-self: start; }
.form form { padding: 0; }
.line-up { flex-wrap: nowrap; }
.line-up label { flex: 1; min-width: 0; }
.picks button { width: 100%; text-align: left; font: 12px var(--fig-font); }
.picks li + li { margin-top: 4px; }
.drop { color: var(--bad); margin-top: 8px; }
[data-mode="Edit"] .row { cursor: grab; }
.next { display: flex; gap: 4px; }
.next button { border-color: transparent; padding: 3px 6px; }
.next button:first-child { flex: 1; min-width: 0; text-align: left; display: grid; }
.next button:last-child:not(:first-child) { color: var(--sub); font: 12px var(--fig-font); }
.next .came { grid-column: 1; }
[data-mode="Simulate"] .next button { border-color: var(--line); }
[data-mode="Simulate"] .part li + li { margin-top: 4px; }
textarea { width: 100%; font: 12px var(--fig-font); resize: vertical; margin-top: 4px; }
.controls { display: flex; gap: 8px; padding: 6px 10px; border-top: 1px solid var(--line); }
.zoom { margin-left: auto; }
.actors ul { list-style: none; }
.actors ul ul { padding-left: 14px; }
.actors button { display: flex; gap: 8px; width: 100%; border-color: transparent; padding: 2px 6px; text-align: left; }
.actors .name { font-family: inherit; font-size: 13px; white-space: nowrap; }
.actors .state { color: var(--sub); margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.actors [aria-current] { background: var(--tint); }
.stopped { color: var(--sub); }
.history { flex: 0 1 45%; min-height: 90px; display: flex; flex-direction: column; border-bottom: 1px solid var(--line); }
.history .title { display: flex; align-items: center; gap: 5px; padding: 6px 8px; }
.title h2 { flex: 1; }
.earlier { padding: 0 8px 6px; color: var(--sub); }
.history ol { list-style: none; overflow: auto; flex: 1; padding-bottom: 6px; }
.history ol:focus-visible, .details:focus-visible { outline-offset: -2px; }
.history li { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 0 6px; padding: 3px 8px; cursor: pointer; border-left: 3px solid transparent; }
.history li:hover { background: var(--sunk); }
.history li[aria-selected="true"] { background: var(--tint); border-color: var(--accent); }
.when { color: var(--sub); font-size: 11px; text-align: right; padding-top: 1px; font-variant-numeric: tabular-nums; }
.what, .came { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.path { color: var(--sub); }
.came { grid-column: 2; color: var(--sub); font-size: 12px; }
.failed .came { color: var(--bad); }
.stage { flex: 1; position: relative; overflow: auto; background: var(--sunk); padding: 12px; }
.views { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 18px; }
.empty { color: var(--sub); }
.details { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px 16px; display: flex; flex-direction: column; gap: 6px; align-items: stretch; }
.details > h2:not(:first-child) { margin-top: 10px; }
.details > button { align-self: start; }
.details p, .details dd, .details li { overflow-wrap: anywhere; }
.details ul:not(.tree), .details ol { padding-left: 18px; }
dt { margin-top: 3px; }
dd { color: var(--sub); }
.ask { color: var(--sub); }
.alert, .fixed { background: var(--sunk); border-left: 3px solid var(--accent); padding: 5px 9px; }
.fixed { border-color: var(--line); }
.tree { list-style: none; }
.tree .tree { padding-left: 14px; }
.tree button { border: 0; padding: 0; min-height: 22px; background: none; text-align: left; }
.fold::before { content: "▸ "; color: var(--sub); }
.fold[aria-expanded="true"]::before { content: "▾ "; }
.tree .name { color: var(--sub); }
.tree .ask { text-decoration: underline; color: var(--accent); }
form { display: flex; flex-wrap: wrap; gap: 6px; align-items: end; padding: 4px 0; }
label { display: flex; flex-direction: column; color: var(--sub); font-size: 12px; flex: 1 1 100%; }
label > * { color: var(--ink); font: 12px var(--fig-font); }
a, .line { font: 12px var(--fig-font); color: var(--accent); }
.faults { list-style: none; padding: 0 !important; display: grid; gap: 8px; }
.faults li { border-left: 3px solid var(--bad); padding-left: 9px; }
pre { background: var(--sunk); padding: 6px 8px; border-radius: 5px; overflow: auto; white-space: pre-wrap; }
.diff { white-space: pre; max-height: 260px; flex: none; }
.added { color: var(--good); }
.gone { color: var(--bad); }
.bar { position: sticky; bottom: -16px; margin: 0 -12px -16px; padding: 8px 12px; background: var(--paper); border-top: 1px solid var(--line); }
.unseen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.diagram { display: block; font: 12px var(--fig-font); user-select: none; -webkit-user-select: none; }
.diagram text { font-size: 12px; }
.frame rect { fill: none; stroke: var(--line); stroke-dasharray: 4 4; }
.frame text { fill: var(--sub); font-size: 11px; }
.body { fill: var(--paper); stroke: var(--line); }
.shared .body { stroke-dasharray: 4 3; }
.shared .title { font-style: italic; }
.active .body { stroke: var(--accent); stroke-width: 2; }
.active .head .hit { fill: var(--accent); }
.active .head text { fill: var(--paper); }
.over .body { stroke: var(--accent); stroke-width: 3; }
.title { font-weight: 600; }
.head, .row, .pill { cursor: pointer; outline: none; }
.hit { fill: transparent; stroke: none; }
.pill .hit { fill: var(--paper); stroke: var(--line); }
.pill.ready .hit { stroke: var(--accent); }
.ready text { fill: var(--accent); }
.sends .row:not(.ready), .sends .pill:not(.ready) { opacity: .55; }
.head:hover .hit, .row:hover .hit, .pill:hover .hit { fill: var(--sunk); }
.active .head:hover .hit { fill: var(--accent); }
.row.taken .hit, .pill.taken .hit { fill: var(--tint); }
[aria-pressed="true"] > .hit { fill: var(--tint); stroke: var(--accent); }
.active .head[aria-pressed="true"] > .hit { fill: var(--accent); stroke: var(--ink); stroke-width: 2; }
:focus-visible > .hit { stroke: var(--accent); stroke-width: 2; }
.active .head:focus-visible > .hit { stroke: var(--ink); }
.glyph, .note, .idle text { fill: var(--sub); }
.ready .glyph, .ready .note { fill: var(--accent); }
.note, .tag { font-size: 11px !important; font-variant-numeric: tabular-nums; }
.fault { fill: var(--bad); font-weight: 700; }
.wire { fill: none; stroke: var(--wire); stroke-width: var(--fig-weight); pointer-events: none; }
.wire.near { stroke: var(--sub); }
.wire.taken { stroke: var(--accent); stroke-width: 2; }
.wire.picked { stroke: var(--accent); stroke-width: 2.5; }
.ghost { stroke-dasharray: 5 4; }
@media (prefers-reduced-motion: no-preference) {
  .body, .head .hit, .row .hit, .pill .hit, .wire { transition: fill .15s, stroke .15s; }
}
@media (forced-colors: active) {
  .active .body, .wire.taken, .wire.picked { stroke: Highlight; }
  .diagram text { fill: CanvasText; }
}
@media (max-width: 900px) {
  .columns { grid-template: minmax(0, 1fr) minmax(0, 1fr) / 210px minmax(0, 1fr); }
  .side:first-child { grid-row: 1 / 3; }
  .side:last-child { border-left: 0; border-top: 1px solid var(--line); }
}
`
