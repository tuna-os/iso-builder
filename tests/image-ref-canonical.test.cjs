const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {DEFAULT_RELAY,parseImage,canonicalInstallRef,sameImageRef,urlImageUsesDefaultRegistry}=require('../app/public/image-ref.js');

test('relay default matches the SHIM initializer it must shadow',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../app/public/app.js'),'utf8');
  const init=source.match(/let SHIM = "([^"]+)"/);
  assert.ok(init);
  assert.equal(DEFAULT_RELAY,init[1]);
});

const R='https://relay.tunaos.org';
for (const [raw,want] of [
  ['skipjack:gnome',{registry:R,image:'tuna-os/skipjack:gnome'}],
  ['tuna-os/skipjack:gnome',{registry:R,image:'tuna-os/skipjack:gnome'}],
  ['ghcr.io/tuna-os/skipjack:gnome',{registry:R,image:'tuna-os/skipjack:gnome'}],
  ['quay.io/example/os:stable',{registry:'https://quay.io',image:'example/os:stable'}],
  ['registry.example.org:5000/a/b:c',{registry:'https://registry.example.org:5000',image:'a/b:c'}],
  ['  tuna-os/x:y \n',{registry:R,image:'tuna-os/x:y'}],
]) test(`parseImage ${JSON.stringify(raw)}`,()=>{
  assert.deepEqual(parseImage(raw,R),want);
});

test('parseImage uses an explicit shim, else globalThis.SHIM, else the default relay',()=>{
  assert.equal(parseImage('a/b:c','https://r.example').registry,'https://r.example');
  assert.equal(parseImage('a/b:c').registry,DEFAULT_RELAY);
  globalThis.SHIM='https://g.example';
  try{assert.equal(parseImage('a/b:c').registry,'https://g.example');}finally{delete globalThis.SHIM;}
});

for (const [raw,want] of [['x:y',true],['a/b:c',true],['ghcr.io/a/b:c',true],['quay.io/a/b:c',false],['h:5000/a:b',false]])
  test(`urlImageUsesDefaultRegistry ${JSON.stringify(raw)}`,()=>{assert.equal(urlImageUsesDefaultRegistry(raw),want);});

for (const [raw,registry,image,want] of [
  ['tuna-os/skipjack:gnome','https://relay.tunaos.org','tuna-os/skipjack:gnome','ghcr.io/tuna-os/skipjack:gnome'],
  ['ghcr.io/tuna-os/skipjack:gnome','https://relay.tunaos.org','tuna-os/skipjack:gnome','ghcr.io/tuna-os/skipjack:gnome'],
  ['skipjack:gnome','https://relay.tunaos.org','tuna-os/skipjack:gnome','ghcr.io/tuna-os/skipjack:gnome'],
  ['quay.io/example/os:stable','https://quay.io','example/os:stable','quay.io/example/os:stable'],
  ['registry.example.org:5000/a/b:c','https://registry.example.org:5000','a/b:c','registry.example.org:5000/a/b:c'],
  ['tuna-os/skipjack:gnome','https://relay.example.org','tuna-os/skipjack:gnome','tuna-os/skipjack:gnome'],
  ['  tuna-os/x:y  ','https://relay.tunaos.org','tuna-os/x:y','ghcr.io/tuna-os/x:y'],
]) test(`canonical ${JSON.stringify(raw)} via ${registry}`,()=>{
  assert.equal(canonicalInstallRef(raw,registry,image),want);
});

for (const [a,b,want] of [
  ['ghcr.io/tuna-os/x:y','tuna-os/x:y',true],
  ['tuna-os/x:y','ghcr.io/tuna-os/x:y',true],
  ['tuna-os/x:y','tuna-os/x:y',true],
  ['ghcr.io/tuna-os/x:y','ghcr.io/tuna-os/x:y',true],
  ['tuna-os/x:y','tuna-os/z:y',false],
  ['quay.io/a:b','tuna-os/a:b',false],
  ['','tuna-os/x:y',false],
]) test(`sameImageRef ${JSON.stringify(a)} ${JSON.stringify(b)}`,()=>{
  assert.equal(sameImageRef(a,b),want);
});
