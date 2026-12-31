import { installFatalHandler } from '../../dist/log.js';

installFatalHandler();
Promise.reject(new RangeError('SECRET-MARKER'));
