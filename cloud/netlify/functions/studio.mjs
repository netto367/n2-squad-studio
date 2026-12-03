import {createAPI} from '../../api.mjs';
export default request=>createAPI(process.env)(request);
export const config={path:'/api/*'};
