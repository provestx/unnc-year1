import type {Data} from './workbench-types';
export const POTATO_COURSE:string;
export const POTATO_NAME:string;
export const potatoBank:{id:string;question:string;answer:string}[];
export const potatoRevision:string;
export const potatoFilePath:string;
export function withPotatoCourse<T extends Data>(data:T):T;
