import {createAPI} from '../../api.mjs';

export default {
  fetch(request) { return createAPI(process.env)(request); }
};
