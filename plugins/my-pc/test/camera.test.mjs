import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { cameraFeed, jpegReader } from '../server/camera.ts';

const frame = Buffer.from([255,216,33,41,255,217]);
function fixture(){
  const children = [];
  const feed = cameraFeed(() => {
    const child = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(), stdout: new EventEmitter(), killed: false,
      kill() { this.killed = true; }
    });
    children.push(child);
    return child;
  });
  function watch(slow) {
    const ctrl = new AbortController();
    const events = [];
    feed.subscribe({signal:ctrl.signal, async push(e) { events.push(e); await slow; }});
    return {events, stop: () => ctrl.abort()};
  }
  return {children,feed,watch};
}

test('Учитывает разрывы маркеров JPEG и несколько кадров в пакете', () => {
  const bytes = Buffer.concat([Buffer.from('noise'), frame, frame]);
  for (let i=0;i<=bytes.length;i++) {
    const seen=[];
    const read=jpegReader(f=>seen.push(f));
    read(bytes.subarray(0,i));
    read(bytes.subarray(i));
    assert.deepEqual(seen,[frame,frame]);
  }
});

test('Отбрасывает слишком большой кадр и продолжает чтение', () => {
  const seen=[];
  const read=jpegReader(f=>seen.push(f));
  read(Buffer.concat([frame.subarray(0,2),Buffer.alloc(500000)]));
  read(frame);
  assert.deepEqual(seen,[frame]);
});

test('Камера включается только по запросу. Два зрителя делят одно соединение', () => {
  const {children,feed,watch}=fixture();
  const ctrl=new AbortController();
  ctrl.abort();
  feed.subscribe({signal:ctrl.signal,async push(){}});
  assert.equal(children.length,0);
  const a=watch(), b=watch();
  assert.equal(children.length,1);
  const c=children[0];
  c.stdout.emit('data',frame);
  assert.deepEqual(a.events,[{type:'frame',jpeg:frame.toString('base64')}]);
  assert.deepEqual(a.events,b.events);
  a.stop();
  assert.equal(c.killed,false);
  b.stop();
  assert.equal(c.killed,true);
  feed.dispose();
});

test('При ошибке и повторной попытке кадры прошлого сеанса не доходят', () => {
  const {children,feed,watch}=fixture();
  const a=watch();
  children[0].stderr.emit('data','Device or resource busy');
  children[0].emit('close',1);
  assert.equal(a.events[0].type,'error');
  assert.match(a.events[0].message,/заняло/);
  const b=watch();
  a.stop();
  children[0].stdout.emit('data',frame);
  assert.equal(b.events.length,0);
  children[1].stdout.emit('data',frame);
  assert.equal(b.events[0].type,'frame');
  feed.dispose();
  assert.equal(children[1].killed,true);
});

test('Задержавшийся зритель пропускает кадры без очереди', async () => {
  const {children,feed,watch}=fixture();
  const a=watch(new Promise(()=>{})), b=watch();
  children[0].stdout.emit('data',frame);
  await new Promise(r=>setImmediate(r));
  children[0].stdout.emit('data',frame);
  assert.equal(a.events.length,1);
  assert.equal(b.events.length,2);
  feed.dispose();
});
