import {Store} from '../../store.mjs';
export const handler=async()=>{await new Store(process.env).rpc('maintenance',{}, {admin:true});return {statusCode:200};};
export const config={schedule:'@daily'};
