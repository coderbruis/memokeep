const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),domino=require('@mixmark-io/domino');
const formats=require('../web/domain/card-formats.js');
function fixture(){const window=domino.createWindow('<main><div id="front"></div><div id="back"></div></main>');if(!Object.getOwnPropertyDescriptor(window.Element.prototype,'dataset'))Object.defineProperty(window.Element.prototype,'dataset',{get(){const node=this;return new Proxy({},{get:(_,key)=>node.getAttribute('data-'+String(key).replace(/[A-Z]/g,c=>'-'+c.toLowerCase())),set:(_,key,value)=>{node.setAttribute('data-'+String(key).replace(/[A-Z]/g,c=>'-'+c.toLowerCase()),value);return true}})}});window.MemoKeepCardFormats=formats;window.memoKeepDesktop={readNoteImage:async()=>({dataUrl:'data:image/png;base64,AA=='})};const context=vm.createContext({window,document:window.document,console});vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/review-presentation.js'),'utf8')+'\nglobalThis.presentation=ReviewPresentation;',context);return{document:window.document,presentation:context.presentation};}
test('cloze formats hide all answers on question and reveal them on answer with optional hints',()=>{const f=fixture(),card={cardType:'cloze',question:'超时 {{c1::2 秒}}，重试 {{c2::2 次::次数}}',answer:'2 秒；2 次'};f.presentation.renderContent(f.document.querySelector('#front'),card.question,card);assert.equal(f.document.querySelector('#front').textContent,'超时 ［…］，重试 次数');assert(!f.document.querySelector('#front').textContent.includes('2 秒'));f.presentation.renderAnswer(f.document.querySelector('#back'),card.answer,card);assert(f.document.querySelector('#back').textContent.includes('2 秒'));assert.equal(f.document.querySelectorAll('.cf-cloze.revealed').length,2);});
test('image occlusion front does not leak an unmasked copy while back reveals the original',()=>{const f=fixture(),ref='memokeep-image://12345678-1234-4234-8234-123456789abc',card={cardType:'image-occlusion',question:`图中内容？\n![遮挡题图](${ref}#w=100)`,answer:'答案',imageOcclusion:{reference:ref,x:.2,y:.3,w:.4,h:.2}};f.presentation.renderContent(f.document.querySelector('#front'),card.question,card);assert.equal(f.document.querySelector('#front').querySelectorAll('img').length,1);assert.equal(f.document.querySelector('.cf-occlusion-mask').style.left,'20%');f.presentation.renderAnswer(f.document.querySelector('#back'),card.answer,card);assert.equal(f.document.querySelector('#back').querySelectorAll('.cf-occlusion-mask').length,0);assert(f.document.querySelector('#back').textContent.includes('答案'));});
test('format metadata validates markers, bounds rectangles and keeps reverse relation without touching scheduling',()=>{const base={cardType:'image-occlusion',imageOcclusion:{reference:'memokeep-image://12345678-1234-4234-8234-123456789abc',x:-2,y:3,w:5,h:4},reverseOf:'original',schedulerData:{stability:3},dueAt:42};const before=structuredClone(base),normalized=formats.normalizeCardFormat(base);assert.equal(normalized.imageOcclusion.x,0);assert(normalized.imageOcclusion.y+normalized.imageOcclusion.h<=1);assert.equal(normalized.reverseOf,'original');assert.deepEqual(base,before);assert(formats.validateCardFormat({cardType:'cloze',question:'未标记'}));assert.equal(formats.clozeAnswer('{{c1::2秒}}与{{c2::幂等::规则}}'),'2秒；幂等');});
test('ordinary question rendering and image reference summaries remain compatible',()=>{const f=fixture();f.presentation.renderContent(f.document.querySelector('#front'),'<script>literal</script>');assert.equal(f.document.querySelector('#front').querySelectorAll('script').length,0);assert.equal(f.document.querySelector('#front').textContent,'<script>literal</script>');assert.equal(f.presentation.summary('正文 {{c1::秘密}}'),'正文 ［…］');});
test('quality hints are local observations rather than a mastery score',()=>{assert.equal(formats.cardQualityIssues({question:'短问题',answer:'短答案',lapseCount:0}).length,0);assert(formats.cardQualityIssues({question:'问题一？问题二？',answer:'x',lapseCount:3}).length>=2);});

test('distinct masks of one image remain separate questions while ordinary duplicate rules are unchanged',()=>{const image={cardType:'image-occlusion',question:'同图遮挡',imageOcclusion:{reference:'memokeep-image://12345678-1234-4234-8234-123456789abc',x:.2,y:.3,w:.3,h:.2}};assert.equal(formats.sameCardPrompt(image,{...image,imageOcclusion:{...image.imageOcclusion,x:.6}}),false);assert.equal(formats.sameCardPrompt(image,structuredClone(image)),true);assert.equal(formats.sameCardPrompt({question:'题目'},{question:' 题目 '}),true);});

test('胶带卡正面加载前、加载后与放大都遮挡全部目标，翻面只显示一次快照', async () => {
  const { document, presentation } = fixture();
  const front = document.querySelector('#front'), back = document.querySelector('#back');
  const reference = 'memokeep-image://12345678-1234-4234-8234-123456789abc';
  const tapes = [
    { id: 'a', x: .1, y: .2, w: .3, h: .05, color: 0, index: 1 },
    { id: 'b', x: .98, y: .97, w: .02, h: .03, color: 3, index: 12 },
  ];
  const card = { cardType: 'image-occlusion', canvasSource: { canvasId: 'c', tapes },
    question: '公式？ ![重复](' + reference + ')', answer: '补充说明\n![画布快照](' + reference + ')',
    imageOcclusion: { reference, x: 0, y: 0, w: 1, h: 1 } };
  presentation.renderContent(front, card.question, card);
  assert.equal(front.querySelectorAll('img').length, 1);
  assert.equal(front.querySelectorAll('.cf-tape-mask').length, 2);
  assert.equal(front.querySelector('.cf-tape-mask').textContent, '01');
  assert.equal(front.querySelector('[data-color="3"]').style.width, '2%');
  await Promise.resolve();
  assert.ok(front.querySelector('img').src);
  const create = document.createElement.bind(document);
  Object.defineProperty(document, 'createElement', { value(tag) {
    const node = create(tag);
    if (tag === 'dialog') Object.defineProperties(node, {
      showModal: { value() {} },
      append: { value(...children) { children.forEach(child => node.appendChild(child)); } },
    });
    return node;
  } });
  front.querySelector('figure').onclick();
  assert.equal(document.querySelectorAll('dialog img').length, 1);
  assert.equal(document.querySelectorAll('dialog .cf-tape-mask').length, 2);
  presentation.renderAnswer(back, card.answer, card);
  assert.equal(back.querySelectorAll('img').length, 1);
  assert.equal(back.querySelectorAll('.cf-tape-mask').length, 0);
  assert.equal(back.textContent.trim(), '补充说明');
  tapes[1].w = -1;
  presentation.renderContent(front, card.question, card);
  assert.equal(front.querySelectorAll('img').length, 0);
  assert.match(front.textContent, /胶带信息不可用/);
});
