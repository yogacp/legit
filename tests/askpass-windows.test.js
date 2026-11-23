import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { askpassAvailable, createAskpass, helperScript, pipePath, programPathAllowed } from '../server/askpass.js';

describe('where the askpass broker is available', () => {
  it('is on for macOS and Linux, and on Windows only when asked for', () => {
    expect(askpassAvailable({ platform: 'darwin', env: {} })).toBe(true);
    expect(askpassAvailable({ platform: 'linux', env: {} })).toBe(true);
    expect(askpassAvailable({ platform: 'win32', env: {} })).toBe(false);
    expect(askpassAvailable({ platform: 'win32', env: { LEGIT_WINDOWS_ASKPASS: '0' } })).toBe(false);
    expect(askpassAvailable({ platform: 'win32', env: { LEGIT_WINDOWS_ASKPASS: 'yes' } })).toBe(false);
    expect(askpassAvailable({ platform: 'win32', env: { LEGIT_WINDOWS_ASKPASS: '1' } })).toBe(true);
  });

  it('follows the platform and environment a broker is made with', () => {
    expect(createAskpass({ platform: 'win32', env: {} }).available).toBe(false);
    expect(createAskpass({ platform: 'win32', env: { LEGIT_WINDOWS_ASKPASS: '1' } }).available).toBe(true);
    expect(createAskpass({ platform: 'linux', env: {} }).available).toBe(true);
  });

  it('refuses to issue a grant on Windows without the flag and creates nothing on disk', async () => {
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith('legit-ap-')).length;
    const broker = createAskpass({ platform: 'win32', env: {} });
    await expect(broker.issue({ purpose: 'test', answer: () => ({ value: 'x' }) })).rejects.toThrow(/not available/);
    broker.close();
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith('legit-ap-')).length).toBe(before);
  });
});

describe('the pipe a Windows broker listens on', () => {
  it('is a named pipe with a random part', () => {
    expect(pipePath('0123abcd')).toBe('\\\\.\\pipe\\legit-askpass-0123abcd');
  });
});

describe('the program git runs for a question', () => {
  const node = 'C:\\Program Files\\Legit\\node.exe';
  const helper = 'C:\\Program Files\\Legit\\server\\askpass-helper.js';

  it('is a .cmd on Windows that quotes both paths, also with spaces, and forwards every argument', () => {
    expect(helperScript({ platform: 'win32', nodePath: node, helperPath: helper })).toEqual({
      name: 'ask.cmd',
      mode: 0o700,
      content: `@echo off\r\n"${node}" "${helper}" %*\r\n`,
    });
  });

  it('is an sh script elsewhere, with single quotes escaped', () => {
    expect(helperScript({ platform: 'darwin', nodePath: '/Applications/Legit.app/node', helperPath: '/srv/it\'s/helper.js' })).toEqual({
      name: 'ask.sh',
      mode: 0o700,
      content: "#!/bin/sh\nexec '/Applications/Legit.app/node' '/srv/it'\\''s/helper.js' \"$@\"\n",
    });
  });

  it.each(['%', '^', '&', '|', '<', '>', '!', '"', "'", ';', '`', '\n', '\r'])('refuses a Windows path containing %j, for either path', (character) => {
    expect(() => helperScript({ platform: 'win32', nodePath: `C:\\a${character}b\\node.exe`, helperPath: helper })).toThrow(/characters/);
    expect(() => helperScript({ platform: 'win32', nodePath: node, helperPath: `C:\\a${character}b\\helper.js` })).toThrow(/characters/);
  });

  it('accepts a script path without spaces on Windows and only plain characters on unix', () => {
    expect(programPathAllowed('C:\\Users\\yoga\\AppData\\Local\\Temp\\legit-ap-abc123\\ask.cmd', 'win32')).toBe(true);
    expect(programPathAllowed('C:/Users/yoga/Temp/legit-ap-abc/ask.cmd', 'win32')).toBe(true);
    expect(programPathAllowed('C:\\Users\\Yoga Cahya\\Temp\\ask.cmd', 'win32')).toBe(false);
    expect(programPathAllowed('C:\\a&b\\ask.cmd', 'win32')).toBe(false);
    expect(programPathAllowed('/var/folders/x/T/legit-ap-abc/ask.sh', 'darwin')).toBe(true);
    expect(programPathAllowed('/var/my folder/ask.sh', 'linux')).toBe(false);
  });
});
