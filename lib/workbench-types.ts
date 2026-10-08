export type StudyFile={path:string;name:string;week:string;size:number};
export type Course={id:string;name:string;code:string;semester:string;dir:string;notion:string|null;files:StudyFile[];questions:number;due:number;mastery:Record<string,number>};
export type Question={id:string;course:string;week:string;short:string;question:string;mastery:string;streak:number;last:string;next:string;active:boolean;due:boolean};
export type Task={id:string|null;title:string;type:string;due:string|null;next:string;notion:string;course:string|null;optional:boolean;completed:boolean;verified:boolean;overdue:boolean;withinWeek:boolean;changed:boolean};
export type Item={id:string;question:string;course:string;week:string;answer:string;state:'pending'|'answered'|'skipped'};
export type Session={id?:string;createdAt?:string;updatedAt?:string;status?:string;workspace?:string;label:string;items:Item[];index:number};
export type Data={storageMode?:'local'|'cloud';importedAt?:string;today:string;end:string;week:string;readAt:string;project:string;courses:Course[];tasks:Task[];questions:Question[];sessions:Session[];recordings:string|null;feedback:{course:string;path:string;status:string;updatedAt:string|null}[];sync:{notionReadAt:string|null;notionComplete:boolean;notionTotal:number;localAlignedAt:string|null;recordingsCheckedAt:string|null;liveConfigured:boolean;differences:number}};
