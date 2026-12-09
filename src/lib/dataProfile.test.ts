import { describe, expect, it } from 'vitest';
import {
  currentDataProfile,
  profileFromRequest,
  profileFromUrl,
  runWithDataProfile,
} from './dataProfile';

describe('data profile defaults', () => {
  it('is public outside any request scope', () => {
    expect(currentDataProfile()).toBe('public');
  });

  it('carries the selected profile through sync and async work', async () => {
    expect(runWithDataProfile('full', () => currentDataProfile())).toBe('full');
    expect(runWithDataProfile('public', () => currentDataProfile())).toBe('public');

    const observed = await runWithDataProfile('full', async () => {
      await Promise.resolve();
      return currentDataProfile();
    });
    expect(observed).toBe('full');
    expect(currentDataProfile()).toBe('public');
  });
});

describe('profile parsing', () => {
  it('requires an explicit profile=full; missing or malformed values are public', () => {
    expect(profileFromUrl('http://localhost/api/tables')).toBe('public');
    expect(profileFromUrl('http://localhost/api/tables?profile=public')).toBe('public');
    expect(profileFromUrl('http://localhost/api/tables?profile=full')).toBe('full');
    expect(profileFromUrl('http://localhost/api/tables?profile=FULL')).toBe('public');
    expect(profileFromUrl('http://localhost/api/tables?profile=fullish')).toBe('public');
    expect(profileFromUrl('http://localhost/api/tables?profile=')).toBe('public');
    expect(profileFromUrl('not a url at all')).toBe('public');
  });

  it('reads NextRequest URLs without changing the default', () => {
    expect(profileFromRequest({ url: 'http://localhost/api/tables' })).toBe('public');
    expect(profileFromRequest({ url: 'http://localhost/api/tables?profile=full' })).toBe('full');
    expect(profileFromRequest({
      url: 'http://localhost/api/tables?profile=public',
      nextUrl: new URL('http://localhost/api/tables?profile=public'),
    })).toBe('public');
  });
});