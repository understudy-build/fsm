import { examples as autosave } from "./autosave.js"
import { examples as communications } from "./communications.js"
import { examples as compensation } from "./compensation.js"
import { examples as composer } from "./composer.js"
import { examples as connections } from "./connections.js"
import { examples as controls } from "./controls.js"
import { examples as coordination } from "./coordination.js"
import { examples as distributed } from "./distributed.js"
import { examples as durability } from "./durability.js"
import { examples as events } from "./events.js"
import { examples as graphs } from "./graphs.js"
import { examples as hierarchy } from "./hierarchy.js"
import { examples as interaction } from "./interaction.js"
import { examples as live } from "./live.js"
import { examples as navigation } from "./navigation.js"
import { examples as operations } from "./operations.js"
import { examples as parallel } from "./parallel.js"
import { examples as publishing } from "./publishing.js"
import { examples as replication } from "./replication.js"
import { examples as scheduling } from "./scheduling.js"
import { examples as semantics } from "./semantics.js"
import { examples as shopping } from "./shopping.js"
import { examples as supervision } from "./supervision.js"
import { examples as time } from "./time.js"
import { examples as transactions } from "./transactions.js"
import { examples as widget } from "./widget.js"
import { examples as workflows } from "./workflows.js"

export const corpus = [
  ...autosave,
  ...communications,
  ...compensation,
  ...composer,
  ...connections,
  ...controls,
  ...coordination,
  ...distributed,
  ...durability,
  ...events,
  ...graphs,
  ...hierarchy,
  ...interaction,
  ...live,
  ...navigation,
  ...operations,
  ...parallel,
  ...publishing,
  ...replication,
  ...scheduling,
  ...semantics,
  ...shopping,
  ...supervision,
  ...time,
  ...transactions,
  ...widget,
  ...workflows,
].sort((a, b) => a.path.localeCompare(b.path))
