// Loaded before each smoke by run-smokes.mjs. Side by side on a busy computer
// the editor takes longer to start than the 15 or 30 seconds a smoke allows
// for it, and Vite builds the page anew for each smoke.
import { chromium } from 'playwright';

const WAIT_MS = 120_000;
const LONG_WAIT_MS = 15_000;

function patientPage(page) {
  page.setDefaultTimeout(WAIT_MS);
  for (const load of ['goto', 'reload']) {
    const own = page[load].bind(page);
    page[load] = (...args) => {
      const options = args[load === 'goto' ? 1 : 0];
      const longer = { ...options, timeout: Math.max(options?.timeout ?? 0, WAIT_MS) };
      return load === 'goto' ? own(args[0], longer) : own(longer);
    };
  }
  // The long waits a smoke sets itself; the short ones check how quick something is.
  const waitForFunction = page.waitForFunction.bind(page);
  page.waitForFunction = (predicate, arg, options) => waitForFunction(predicate, arg,
    options?.timeout >= LONG_WAIT_MS ? { ...options, timeout: Math.max(options.timeout, WAIT_MS) } : options);
  return page;
}

const launch = chromium.launch.bind(chromium);
chromium.launch = async (options) => {
  const browser = await launch(options);
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (settings) => patientPage(await newPage(settings));
  browser.newContext = async (settings) => {
    const context = await newContext(settings);
    const contextPage = context.newPage.bind(context);
    context.setDefaultTimeout(WAIT_MS);
    context.newPage = async () => patientPage(await contextPage());
    return context;
  };
  return browser;
};
