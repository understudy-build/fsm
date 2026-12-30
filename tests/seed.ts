import * as fc from "fast-check"

// The same cases for every mutant, so that a result does not depend on luck.
fc.configureGlobal({ seed: 1 })
