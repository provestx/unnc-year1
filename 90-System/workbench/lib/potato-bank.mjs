export const POTATO_COURSE = 'POTATO';
export const POTATO_NAME = '测试题（土豆专属）';
// 用户提供的题干及参考答案，原样保留。
export const potatoBank = [
  ['电子封装最基本的定义是什么？', '将集成电路芯片与外部电路连接，并提供物理保护、电气连接和散热管理的工艺过程。'],
  ['电子封装主要有哪四大功能？', '电源/信号分配、机械支撑与保护、散热通道、环境保护。'],
  ['封装在芯片总成本中大约占多少？', '约三分之一。设计、芯片制造、封装测试各占约三分之一。'],
  ['封装的第一层次（一级封装）指的是什么？', '芯片与封装基板或引脚架之间的粘贴、固定、电路连线与封装保护，使之成为可组装的模块元件。'],
  ['封装分为哪四个层次？', '芯片互连级（零级/一级封装）、电子卡级（二级封装）、主电路板级（三级封装）、完整电子产品组装。'],
  ['按与电路板的互连方式，封装可分为哪两大类？', '引脚插入型和表面贴装型。'],
  ['封装技术发展的第一个阶段（20世纪80年代前）主要是什么形式？', '插孔原件时代，主要形式有SIP、DIP、PGA。'],
  ['表面贴装技术（SMT）相比插装技术的主要优势是什么？', '元器件小、可双面安装、重量体积减小、互连密度更高、电气性能更好。'],
  ['封装技术涉及哪些学科知识？', '材料、机械、电子、力学、热学等多学科交叉。'],
  ['封装形式按引脚分布形态可分为哪四种？', '单边引脚、双边引脚、四边引脚、底部引脚。'],
].map(([question, answer], index) => ({id:`POTATO-RQ${String(index+1).padStart(2,'0')}`, question, answer}));
export const potatoRevision = '# 测试题（土豆专属） · 电子封装\n\n来源：用户提供的题库及参考答案。\n\n'+potatoBank.map((q,i)=>`## ${i+1}. ${q.question}\n\n参考答案：${q.answer}`).join('\n\n');
export const potatoFilePath = 'test-bank/POTATO/题库与参考答案.md';
export function withPotatoCourse(data) {
  const questions = potatoBank.map(q=>({id:q.id,course:POTATO_COURSE,week:'题库',short:q.question,question:q.question,mastery:'未作答',streak:0,last:'',next:data.today,active:true,due:true}));
  const course = {id:POTATO_COURSE,name:POTATO_NAME,code:'电子封装',semester:'专属测试',dir:'test-bank/POTATO',notion:null,ephemeral:true,files:[{path:potatoFilePath,name:'题库与参考答案.md',week:'长期资料',size:new TextEncoder().encode(potatoRevision).length}],questions:questions.length,due:questions.length,mastery:{'未作答':questions.length,'未掌握':0,'模糊':0,'掌握':0}};
  return {...data,courses:[...data.courses.filter(c=>c.id!==POTATO_COURSE),course],questions:[...data.questions.filter(q=>q.course!==POTATO_COURSE),...questions]};
}
