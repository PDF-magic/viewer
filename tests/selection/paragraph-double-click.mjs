import assert from 'node:assert/strict';
import test from 'node:test';
import { paragraphAtSpan, paragraphCopyText, installParagraphDoubleClick } from '../../src/viewer/selection/paragraph-double-click.js';

function span(text, x, y, width = text.length * 6, dataset = {}, height = 12) {
  return { textContent: text, dataset, getBoundingClientRect: () => ({
    left: x, right: x + width, top: y, bottom: y + height, width, height,
  }) };
}

test('selects all wrapped lines but stops at a new paragraph indent', () => {
  const a = span('This is a paragraph', 20, 20, 160);
  const b = span('continued on line two', 20, 35, 150);
  const c = span('with a third line.', 20, 50, 140);
  const d = span('A separate paragraph', 48, 65, 180);
  const e = span('continues here', 20, 80, 130);
  assert.deepEqual(paragraphAtSpan([a,b,c,d,e],b).spans, [a,b,c]);
  assert.equal(paragraphCopyText(paragraphAtSpan([a,b,c,d,e],b).lines),
    'This is a paragraph continued on line two with a third line.');
  assert.deepEqual(paragraphAtSpan([a,b,c,d,e],e).spans, [d,e]);
});

test('splits tightly set paragraphs with a modest first-line indent', () => {
  // Page 2 of the Bitcoin whitepaper uses a 26px indent with 18px text
  // and the same 21px baseline spacing on both sides of the break.
  const a = span('The first paragraph starts here', 262, 0, 685, {}, 18);
  const b = span('and continues to this almost full last line.', 236, 21, 684, {}, 18);
  const c = span('The second paragraph begins here', 262, 42, 686, {}, 18);
  const d = span('and wraps back to the margin.', 236, 63, 360, {}, 18);
  const spans = [a, b, c, d];
  assert.deepEqual(paragraphAtSpan(spans, b).spans, [a, b]);
  assert.deepEqual(paragraphAtSpan(spans, c).spans, [c, d]);
});

test('keeps hanging indents with their opening line', () => {
  const a = span('Opening line ends in a complete sentence.', 236, 0, 710, {}, 18);
  const b = span('The hanging indent continues here', 262, 21, 686, {}, 18);
  const c = span('and stays indented on the final line.', 262, 42, 360, {}, 18);
  assert.deepEqual(paragraphAtSpan([a, b, c], b).spans, [a, b, c]);
});

test('uses semantic tags instead of visual guesses when available', () => {
  const a = span('Tagged paragraph line one',20,20,175,{copyBlock:'5',copyRole:'P'});
  const b = span('line two',20,35,80,{copyBlock:'5',copyRole:'P'});
  const c = span('Different block',20,50,150,{copyBlock:'6',copyRole:'P'});
  assert.deepEqual(paragraphAtSpan([a,b,c],b).spans,[a,b]);
});

test('excludes other columns and detached headings', () => {
  const left1 = span('Left column line one',20,20,155);
  const left2 = span('Left column line two',20,35,150);
  const right1 = span('Right column line one',220,20,155);
  const right2 = span('Right column line two',220,35,150);
  const heading = span('Heading',20,0,55,{},20);
  const items=[heading,right2,left1,right1,left2];
  assert.deepEqual(paragraphAtSpan(items,left1).spans,[left1,left2]);
  assert.deepEqual(paragraphAtSpan(items,right1).spans,[right1,right2]);
});

test('reflows split font runs using the existing Markdown formatter', () => {
  const a = span('Hello',20,20,35,{markdownBold:'true'});
  const b = span('world.',60,20,40,{markdownItalic:'true'});
  const c = span('Again.',20,35,60);
  const p=paragraphAtSpan([a,b,c],b);
  assert.deepEqual(p.spans,[a,b,c]);
  assert.equal(paragraphCopyText(p.lines,true),'**Hello** _world._ Again.');
});

function clickHarness() {
  const first=span('Hello world',20,20,100);
  const second=span('from the PDF.',20,35,100);
  const spans=[first,second];
  const layer={querySelectorAll:()=>spans};
  for (const s of spans) s.closest=selector=>selector==='.text-layer'?layer:null;
  const selection={removeAllRanges(){this.ranges=[];},addRange(r){this.ranges.push(r);}};
  const handlers={}, viewHandlers={}, clipboard={};
  let focused = true;
  const doc={
    addEventListener(type,handler){handlers[type]=handler;},
    hasFocus(){return focused;},
    createRange(){return {setStartBefore(s){this.start=s;},setEndAfter(s){this.end=s;}};},
    getSelection(){return selection;},
    execCommand(command){
      assert.equal(command,'copy');
      handlers.copy({clipboardData:{setData(type,value){clipboard[type]=value;}},preventDefault(){}});
      return true;
    },
  };
  const events=[];
  const view={addEventListener(type,handler){viewHandlers[type]=handler;},dispatchEvent(e){events.push(e);},CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail;}}};
  installParagraphDoubleClick({contains:()=>true},{checked:false},doc,view);
  const target={closest(selector){
    if(selector.startsWith('a,'))return null;
    if(selector.startsWith('.text-layer'))return second;
    return null;
  }};
  let prevented = 0;
  const event=(detail, timeStamp, options)=>({button:0,target,detail,timeStamp,
    preventDefault(){ prevented++; }, ...options});
  async function click(detail, timeStamp, options = {}) {
    handlers.pointerdown(event(detail,timeStamp,options));
    if (options.activateDuringPress) {
      focused = true;
      viewHandlers.focus(event(detail,timeStamp+1,options));
    }
    await handlers.click(event(detail,timeStamp+2,options));
    if (detail === 2) await handlers.dblclick(event(detail,timeStamp+2,options));
  }
  return { first, second, selection, clipboard, events, click,
    focus(t) { focused = true; viewHandlers.focus(event(0,t)); },
    blur() { focused = false; viewHandlers.blur(event(0,0)); },
    prevented() { return prevented; },
  };
}

test('an already focused double-click highlights and copies, not an ordinary triple-click', async () => {
  const h=clickHarness();
  const {first,second,selection,clipboard,events}=h;
  await h.click(1,100);
  await h.click(2,180);
  await h.click(3,240);
  assert.equal(clipboard['text/plain'],'Hello world from the PDF.');
  assert.equal(selection.ranges[0].start,first);
  assert.equal(selection.ranges[0].end,second);
  assert.equal(events[0].detail.message,'Copied paragraph');
  assert.equal(events.length,1);
});

for (const focusFirst of [true, false]) {
  test(`focus ${focusFirst ? 'before' : 'during'} pointerdown: the second click remains native, the third copies`, async () => {
    const h=clickHarness();
    h.blur();
    if (focusFirst) h.focus(98);
    await h.click(1,100,{activateDuringPress: !focusFirst});
    await h.click(2,125);
    assert.deepEqual(h.clipboard,{});
    assert.equal(h.prevented(),0);
    assert.equal(h.selection.ranges,undefined);
    await h.click(3,160);
    assert.equal(h.clipboard['text/plain'],'Hello world from the PDF.');
    assert.equal(h.prevented(),1);
  });
}

test('a restarted native count after focus only needs the ordinary double-click', async () => {
  const h=clickHarness();
  h.blur();
  h.focus(98);
  await h.click(1,100);
  await h.click(1,200);
  await h.click(2,260);
  assert.equal(h.clipboard['text/plain'],'Hello world from the PDF.');
});

test('a focus event without an immediate pointer press does not consume a later click', async () => {
  const h=clickHarness();
  h.blur();
  h.focus(10);
  await h.click(1,200);
  await h.click(2,260);
  assert.equal(h.events.length,1);
});

test('modified clicks remain untouched during activation', async () => {
  const h=clickHarness();
  h.blur();
  h.focus(98);
  await h.click(1,100);
  await h.click(2,160,{shiftKey:true});
  await h.click(3,230,{shiftKey:true});
  assert.equal(h.events.length,0);
  assert.equal(h.prevented(),0);
});
