import { AppRegistry, NativeModules } from 'react-native';
import type { BackgroundTaskOptions } from 'react-native-background-actions';

// react-native-background-actions 4.1.0 exposes a single Android service. Its
// JS wrapper stops that singleton whenever *any* old task resolves. Use the same
// native module with one registered provider and an owner per dispatched intent.
const TASK_NAME = 'PocketAiForegroundTask';
const START_TIMEOUT_MS = 15_000;
type Options = BackgroundTaskOptions & { pocketTaskId: string };
type AndroidModule = {
  start: (options: Options) => Promise<void>;
  stop: () => Promise<void>;
  updateNotification: (options: Options) => Promise<void>;
};
type Run = {
  options: Options;
  promoted: boolean;
  ready: Promise<void>;
  acknowledge: () => void;
  finished: Promise<void>;
  finish: () => void;
};

let registered = false;
let sequence = 0;
let current: Run | undefined;

function getModule(): AndroidModule {
  const module = NativeModules.RNBackgroundActions as AndroidModule | undefined;
  if (!module) throw new Error('Android background actions unavailable');
  return module;
}

function registerTask() {
  if (registered) return;
  AppRegistry.registerHeadlessTask(TASK_NAME, () => (data: { pocketTaskId?: string }) => {
    const run = current;
    if (!run) return Promise.resolve();
    if (run.options.pocketTaskId !== data?.pocketTaskId) {
      // RN broadcasts task completion to every live HeadlessJsTaskService.
      // Do not finish a stale intent while a replacement is subscribed but
      // still waiting for RN to add its task to the service's active set.
      return Promise.race([run.ready, run.finished]);
    }
    run.acknowledge();
    return run.finished;
  });
  registered = true;
}

async function stop() {
  const run = current;
  if (!run) return;
  current = undefined;
  try {
    await getModule().stop();
  } finally {
    run.finish();
  }
}

async function start(_iosTask: () => Promise<void>, options: BackgroundTaskOptions) {
  if (current) throw new Error('Android background action already active');
  const module = getModule();
  registerTask();
  let acknowledge!: () => void;
  let finish!: () => void;
  const ready = new Promise<void>(resolve => { acknowledge = resolve; });
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const run: Run = {
    options: { ...options, taskName: TASK_NAME, pocketTaskId: Date.now() + '-' + ++sequence },
    promoted: false, ready, acknowledge, finished, finish,
  };
  current = run;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dispatched = false;
  try {
    // Dispatch alone is not proof of promotion. RNBackgroundActionsTask calls
    // startForeground before starting the headless task with the intent extras.
    await module.start(run.options);
    dispatched = true;
    await Promise.race([
      ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Android foreground service did not acknowledge startup')), START_TIMEOUT_MS);
      }),
    ]);
    if (current !== run) throw new Error('Android foreground service start superseded');
    run.promoted = true;
  } catch (error) {
    if (current === run) {
      if (dispatched) await stop();
      else {
        current = undefined;
        run.finish();
      }
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function updateNotification(update: Partial<BackgroundTaskOptions>) {
  const run = current;
  if (!run?.promoted) return;
  run.options = { ...run.options, ...update, taskName: TASK_NAME };
  await getModule().updateNotification(run.options);
}

export default { start, stop, updateNotification, isRunning: () => current?.promoted === true };
