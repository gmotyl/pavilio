/**
 * Which of pavilio's test runs are heavy, and so wait in the machine-wide queue.
 *
 * Only a run that clearly names test files is not heavy. A wrong "heavy" costs a
 * wait; a wrong "not heavy" runs most of the suite beside somebody else's.
 */

import { statSync } from "node:fs";
import { resolve } from "node:path";

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

const stat = (arg, cwd) => statSync(resolve(cwd, arg), { throwIfNoEntry: false });
const isTestFile = (arg, cwd) => TEST_FILE.test(arg) && stat(arg, cwd)?.isFile() === true;

/**
 * The caller's arguments as vitest has to get them for a named file to count.
 * Vitest ignores everything after `--`, which pnpm passes on, and takes a file
 * after a bare `-u` as the option's value. In both cases it runs the whole suite.
 *
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string[]}
 */
export function vitestArgs(args, cwd) {
  const plain = args.filter((arg) => arg !== "--");
  return plain.map((arg, i) => {
    const bareUpdate = arg === "-u" || arg === "--update";
    return bareUpdate && isTestFile(plain[i + 1] ?? "", cwd) ? "--update=all" : arg;
  });
}

/**
 * Whether a run with these arguments (the caller's, without the script's own) is heavy.
 *
 * @param {string[]} args
 * @param {string} cwd
 * @returns {boolean}
 */
export function isHeavy(args, cwd) {
  let namesFiles = false;
  let option; // the option just before, when it may take the next argument as its value
  for (const arg of vitestArgs(args, cwd)) {
    if (arg.startsWith("-")) {
      option = arg.includes("=") ? undefined : arg;
      continue;
    }
    // Even after an option: it may be one without a value, and then this is a filter.
    if (arg === "" || stat(arg, cwd)?.isDirectory()) return true;
    if (option === undefined || (option !== "--exclude" && isTestFile(arg, cwd))) namesFiles = true;
    option = undefined;
  }
  return !namesFiles;
}
