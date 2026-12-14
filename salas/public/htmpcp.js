// Códigos de error tomados de HTMPCP (protocols.digitalucx.com)
window.HT = {
  names: { 405: 'Method Not Allowed', 409: 'Yerba Exhausted', 418: "I'm a teapot", 422: 'Unprocessable Mate', 430: 'Bombilla Clogged', 432: 'Missing Yerba', 433: 'Empty Thermo', 435: 'Mate Not Prepared', 500: 'Internal Cebador Error' },
  tag(c) { return c + ' · ' + (this.names[c] || ''); },
  msg(c, text) { return '[' + this.tag(c) + '] ' + text; },
};
