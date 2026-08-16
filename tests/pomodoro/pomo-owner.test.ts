import { describePomoConflict, describePomoOwner } from '@/lib/pomodoro-owner';

describe('Pomodoro client ownership messages', () => {
  it('identifies a paused Mac buddy session by task and device', () => {
    expect(describePomoConflict({
      id: 'session-1',
      status: 'PAUSED',
      task: { title: 'Write release notes' },
      owner: { platform: 'macos', device_label: 'Tarun’s MacBook' },
    })).toBe(
      'A Pomodoro for “Write release notes” is already paused on Vouch Pomo Buddy on Tarun’s MacBook. End it there before starting another.',
    );
  });

  it('uses a friendly browser label instead of exposing a user agent', () => {
    expect(describePomoOwner({
      platform: 'web',
      device_label: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
    })).toBe('Safari on Mac');
  });
});
