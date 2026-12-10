// The restart after the page's web process died (MainActivity.kt
// restartAfterRendererGone / endForRestart, RestartActivity.kt): the document
// work under way runs to its end first, with words on the screen; no process
// ends while one of its activities is being paused or has just started
// another (on Android 11 that lost the start and left the home screen).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const dir = '../../src-tauri/gen/android/app/src/main/';
const read = (p) => readFileSync(new URL(dir + p, import.meta.url), 'utf8');
const main = read('java/com/ghosttekz/ocudraw/community/MainActivity.kt');
const helper = read('java/com/ghosttekz/ocudraw/community/RestartActivity.kt');
const documents = read('java/com/ghosttekz/ocudraw/community/DocumentPlugin.kt');
const manifest = read('AndroidManifest.xml');

const body = (src, head) => {
  const at = src.indexOf(head);
  assert.ok(at >= 0, head);
  let depth = 0;
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  return src.slice(at);
};

test('the helper runs in its own process and its own task', () => {
  const el = manifest.match(/<activity[^>]*android:name="\.RestartActivity"[^>]*>/s)?.[0] || '';
  assert.match(el, /android:process=":restart"/);
  assert.match(el, /android:taskAffinity=""/, 'no affinity: the app started with its task cleared never takes the helper with it');
  assert.match(el, /android:exported="false"/);
});

test('the document work under way runs to its end before anything ends, with words on the screen meanwhile', () => {
  assert.match(documents, /private val io = NativeWork\.register\(Executors\.newSingleThreadExecutor\(\)\)/, 'every document read and write is on the drained queue');
  const fn = body(main, 'private fun restartAfterRendererGone');
  assert.ok(fn.indexOf('RENDERER_GONE_AT') < fn.indexOf('NativeWork.drain'), 'the restart is noted first');
  assert.ok(fn.indexOf('setContentView(words)') < fn.indexOf('NativeWork.drain'));
  assert.match(fn, /R\.string\.restart_finishing_save/);
  assert.ok(fn.lastIndexOf('NativeWork.drain') < fn.indexOf('endForRestart()'), 'ended only after the drain');
  assert.doesNotMatch(fn, /killProcess|finishAffinity|startActivity/, 'nothing ends or starts before the drain');
  for (const lang of ['values', 'values-nl']) {
    const strings = read(`res/${lang}/strings.xml`);
    assert.match(strings, /<string name="restart_starting_again">[^<]+<\/string>/, lang);
    assert.match(strings, /<string name="restart_finishing_save">[^<]+<\/string>/, lang);
  }
});

test('in front the helper is started; the old process ends when its activity is destroyed, never at once', () => {
  const end = body(main, 'private fun endForRestart');
  assert.match(end, /if \(lifecycle\.currentState\.isAtLeast\(Lifecycle\.State\.STARTED\)\) \{\s+startActivity\(Intent\(this, RestartActivity/, 'the helper only when the app is in front');
  assert.ok(end.indexOf('Lifecycle.Event.ON_DESTROY') < end.indexOf('finishAffinity()'));
  const kills = end.match(/Process\.killProcess\(Process\.myPid\(\)\)/g) || [];
  assert.equal(kills.length, 2, 'on destroy, and the grace period');
  assert.match(end, /postDelayed\(\{ Process\.killProcess\(Process\.myPid\(\)\) \}, RestartActivity\.OLD_PROCESS_GRACE_MS\)/);
});

test('the helper waits for the old process, starts the app once, and ends only when it is destroyed', () => {
  const resume = body(helper, 'override fun onResume');
  assert.match(resume, /if \(begun\) return/, 'once per helper');
  assert.ok(resume.indexOf('oldProcessAlive(oldPid) && waited < OLD_PROCESS_WAIT_MS') < resume.indexOf('Process.killProcess(oldPid)'), 'the old process is waited for; ended only as a last resort');
  // Asked of the system: an app cannot see another process's /proc entry, so a file check said "gone"
  // while the old process lived, and the app started into it and ended with it (found on Android 16, R8).
  assert.doesNotMatch(helper, /\/proc\//, 'no /proc check');
  const alive = body(helper, 'private fun oldProcessAlive');
  assert.match(alive, /runningAppProcesses/);
  assert.match(alive, /it\.pid == oldPid \|\| it\.processName == packageName/, 'the old pid, or any main process of the app');
  assert.match(alive, /it\.pid != Process\.myPid\(\)/, 'not the helper itself');
  assert.ok(resume.indexOf('Process.killProcess(oldPid)') < resume.indexOf('startActivity(launch)'));
  assert.match(resume, /FLAG_ACTIVITY_NEW_TASK or Intent\.FLAG_ACTIVITY_CLEAR_TASK/, 'one app activity: the old task cleared');
  const afterStart = resume.slice(resume.indexOf('startActivity(launch)'));
  assert.match(afterStart, /finish\(\)/);
  assert.doesNotMatch(afterStart, /killProcess|exit\(/, 'nothing ends the helper right after the start');
  const destroy = body(helper, 'override fun onDestroy');
  assert.match(destroy, /if \(isFinishing\) Process\.killProcess\(Process\.myPid\(\)\)/);
});

test('the words on the screen during a restart also go to the system log', () => {
  const say = body(main, 'private fun say(');
  assert.match(say, /words\.setText\(text\)/);
  assert.match(say, /android\.util\.Log\.i\("OcuDocument", "restart: the screen says: \$\{getString\(text\)\}"\)/);
  const fn = body(main, 'private fun restartAfterRendererGone');
  assert.match(fn, /say\(words, R\.string\.restart_starting_again\)/);
  assert.match(fn, /say\(words, R\.string\.restart_finishing_save\)/);
  assert.doesNotMatch(fn, /setText\(R\.string\./, 'every word shown is logged');
});
