import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const provider = readFileSync(resolve(__dirname, '../../components/pomodoro/PomodoroProvider.tsx'), 'utf8');
const iosModule = readFileSync(resolve(__dirname, '../../modules/pomo-lifecycle/ios/PomoLifecycleModule.swift'), 'utf8');
const androidModule = readFileSync(
  resolve(__dirname, '../../modules/pomo-lifecycle/android/src/main/java/expo/modules/pomolifecycle/PomoLifecycleModule.kt'),
  'utf8',
);
const scenePlugin = readFileSync(resolve(__dirname, '../../plugins/withSceneLifecycle.js'), 'utf8');

describe('mobile Pomodoro ownership lifecycle', () => {
  it('does not request closure from React Native background transitions', () => {
    expect(provider).not.toContain("nextState === 'background'");
    expect(provider).not.toContain('requestOwnedSessionClose');
    expect(provider).toContain('armOwnedPomoExitRequest(activeSessionId)');
  });

  it('uses native termination hooks for iOS and Android', () => {
    expect(iosModule).toContain('applicationWillTerminate');
    expect(scenePlugin).toContain('sceneDidDisconnect');
    expect(androidModule).toContain('OnActivityDestroys');
  });
});
