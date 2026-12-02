/**
 * One import of @anchor-lang/core that works in both environments:
 *  - bundlers (the web app) resolve its ESM build, which has named exports only;
 *  - plain Node ESM (scripts, tests) loads its CommonJS build, whose exports live on `default`.
 */
import * as ns from "@anchor-lang/core";

type AnchorModule = typeof ns;
const mod = (Reflect.get(ns, "default") ?? ns) as AnchorModule;

export const AnchorProvider = mod.AnchorProvider;
export const BN = mod.BN;
export const Program = mod.Program;
