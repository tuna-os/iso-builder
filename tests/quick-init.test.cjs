'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../app/public/quick-init.js'), 'utf8');

function runQuickInit(search) {
  const classes = new Set();
  const context = {
    URLSearchParams,
    location: { search },
    document: {
      documentElement: {
        classList: {
          add(name) { classes.add(name); },
          has(name) { return classes.has(name); },
        },
      },
    },
  };
  context.globalThis = context;
  vm.runInNewContext(SOURCE, context);
  return {
    isQuick: classes.has('quick'),
    quickImage: context.TBOX_QUICK_IMAGE
      ? { variant: context.TBOX_QUICK_IMAGE.variant, flavor: context.TBOX_QUICK_IMAGE.flavor }
      : null,
  };
}

test('bare URL enables quick view without TBOX_QUICK_IMAGE', () => {
  assert.deepEqual(runQuickInit(''), { isQuick: true, quickImage: null });
});

test('TunaOS image link preselects quick view', () => {
  assert.deepEqual(runQuickInit('?image=tuna-os/albacore:gnome'), {
    isQuick: true,
    quickImage: { variant: 'albacore', flavor: 'gnome' },
  });
  assert.deepEqual(runQuickInit('?image=ghcr.io/tuna-os/marlin:kde&platform=linux/amd64'), {
    isQuick: true,
    quickImage: { variant: 'marlin', flavor: 'kde' },
  });
});

test('share links, customize=1, and non-amd64 platforms open full builder', () => {
  assert.deepEqual(runQuickInit('?customize=1'), { isQuick: false, quickImage: null });
  assert.deepEqual(runQuickInit('?image=tuna-os/albacore:gnome&flatpaks=org.mozilla.firefox'), {
    isQuick: false,
    quickImage: null,
  });
  assert.deepEqual(runQuickInit('?image=tuna-os/albacore:gnome&platform=linux/arm64'), {
    isQuick: false,
    quickImage: null,
  });
});
