import { AppRegistry, AppState, NativeModules, Platform } from 'react-native';
import { backgroundTaskService } from '../../src/services/BackgroundTaskService';
import foregroundActions from '../../src/services/ForegroundActions.android';

jest.mock('../../src/services/ForegroundActions', () => jest.requireActual('../../src/services/ForegroundActions.android'));

type Intent = { taskName: string; pocketTaskId: string; taskTitle: string };
const native = {
  start: jest.fn(async (_options: Intent) => {}),
  stop: jest.fn(async () => {}),
  updateNotification: jest.fn(async (_options: Intent) => {}),
};
const previous = Object.getOwnPropertyDescriptor(NativeModules, 'RNBackgroundActions');
const previousOs = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
const previousState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
let receive: (intent: Intent) => Promise<void>;
let registration: jest.SpyInstance;

beforeAll(() => {
  Object.defineProperty(NativeModules, 'RNBackgroundActions', { configurable: true, value: native });
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  registration = jest.spyOn(AppRegistry, 'registerHeadlessTask').mockImplementation((_name, getTask) => {
    receive = getTask();
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
});

afterEach(async () => {
  await backgroundTaskService.stopBackgroundTask();
  jest.useRealTimers();
});
afterAll(() => {
  registration.mockRestore();
  if (previous) Object.defineProperty(NativeModules, 'RNBackgroundActions', previous);
  else Reflect.deleteProperty(NativeModules, 'RNBackgroundActions');
  Object.defineProperty(Platform, 'OS', previousOs);
  if (previousState) Object.defineProperty(AppState, 'currentState', previousState);
  else Reflect.deleteProperty(AppState, 'currentState');
});

const download = () => backgroundTaskService.startBackgroundDownload(
  { type: 'downloadProgress', modelName: 'Voice', progressPercent: 10 }, { requireServiceStart: true },
);

it('waits for promotion before stopping the service and reports both cancelled owners honestly', async () => {
  const first = download();
  await jest.advanceTimersByTimeAsync(1);
  expect(foregroundActions.isRunning()).toBe(false);
  const second = backgroundTaskService.startBackgroundInference('Model', { requireServiceStart: true });
  const stop = backgroundTaskService.stopBackgroundTask();
  await jest.advanceTimersByTimeAsync(1000);
  expect(native.stop).not.toHaveBeenCalled();
  expect(native.start).toHaveBeenCalledTimes(1);
  expect(native.updateNotification).not.toHaveBeenCalled();
  const task = receive(native.start.mock.calls[0][0]);
  const interrupted = { status: 'skipped_no_active_task', serviceRunning: false, requirementSatisfied: false };
  await expect(first).resolves.toMatchObject(interrupted);
  await expect(second).resolves.toMatchObject(interrupted);
  await stop;
  await task;
  expect(native.stop).toHaveBeenCalledTimes(1);
  expect(foregroundActions.isRunning()).toBe(false);
});

it('keeps one registration and isolates native callbacks across back-to-back file downloads', async () => {
  const first = download();
  const intent = native.start.mock.calls[0][0];
  const task = receive(intent);
  await expect(first).resolves.toMatchObject({ status: 'started', requirementSatisfied: true });
  expect(native.updateNotification).toHaveBeenCalledWith(expect.objectContaining({
    taskName: intent.taskName, pocketTaskId: intent.pocketTaskId, taskIcon: expect.any(Object),
    progressBar: { max: 100, value: 10, indeterminate: false }, foregroundServiceType: ['dataSync'],
  }));
  await backgroundTaskService.stopBackgroundTask('download');
  await task;

  const next = download();
  const replacement = native.start.mock.calls[1][0];
  expect(replacement.taskName).toBe(intent.taskName);
  expect(replacement.pocketTaskId).not.toBe(intent.pocketTaskId);
  const finished = jest.fn();
  const delayed = receive(intent).then(finished);
  await jest.advanceTimersByTimeAsync(1500);
  expect(finished).not.toHaveBeenCalled();
  expect(foregroundActions.isRunning()).toBe(false);
  expect(native.stop).toHaveBeenCalledTimes(1);
  const nextTask = receive(replacement);
  await delayed;
  expect(finished).toHaveBeenCalledTimes(1);
  await expect(next).resolves.toMatchObject({ status: 'started', serviceRunning: true });
  await receive(intent);
  expect(native.stop).toHaveBeenCalledTimes(1);
  expect(foregroundActions.isRunning()).toBe(true);
  await backgroundTaskService.stopBackgroundTask();
  await nextTask;
  expect(native.stop).toHaveBeenCalledTimes(2);
  expect(jest.getTimerCount()).toBe(0);
});

it('recovers from missing promotion and finishes late tasks without touching a later owner', async () => {
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const first = download();
    const stale = native.start.mock.calls[0][0];
    const finished = jest.fn();
    const delayed = receive({ ...stale, pocketTaskId: 'expired' }).then(finished);
    await jest.advanceTimersByTimeAsync(14_999);
    expect(finished).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2);
    await delayed;
    expect(finished).toHaveBeenCalledTimes(1);
    await expect(first).resolves.toMatchObject({ status: 'start_failed', serviceRunning: false, requirementSatisfied: false });
    expect(native.stop).toHaveBeenCalledTimes(1);
    await receive(stale);
    const next = download();
    const task = receive(native.start.mock.calls[1][0]);
    await expect(next).resolves.toMatchObject({ status: 'started' });
    await receive(stale);
    expect(native.stop).toHaveBeenCalledTimes(1);
    await backgroundTaskService.stopBackgroundTask();
    await task;
    expect(native.stop).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    warning.mockRestore();
  }
});

it('can retry when Android refuses dispatch before the headless callback', async () => {
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    native.start.mockRejectedValueOnce(new Error('ForegroundServiceStartNotAllowedException'));
    await expect(download()).resolves.toMatchObject({ status: 'start_failed', failureCategory: 'foreground_service_start_not_allowed' });
    expect(native.stop).not.toHaveBeenCalled();
    const next = download();
    const task = receive(native.start.mock.calls[1][0]);
    await expect(next).resolves.toMatchObject({ status: 'started' });
    await backgroundTaskService.stopBackgroundTask();
    await task;
  } finally {
    warning.mockRestore();
  }
});
