import { describe, expect, it } from 'vitest';
import {
	compareCodePoints,
	EXAMPLES,
	formatMatches,
	JsonPathError,
	MAX_NODES,
	parseJsonPath,
	queryJson,
	SAMPLE,
	sliceIndexes,
	translateIRegexp,
	type JsonValue,
} from './logic';

/**
 * Cases in the shape of the JSONPath Compliance Test Suite: a selector, a document, and either
 * the expected values (in order) or `invalid`. Written from RFC 9535, as the suite can't be
 * fetched here; names follow the suite's where we know them.
 */
interface Case {
	name: string;
	selector: string;
	document?: JsonValue;
	result?: JsonValue[];
	paths?: string[];
	invalid?: true;
}

const digits: JsonValue = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const ab = { a: 'A', b: 'B' };
const U2028 = String.fromCharCode(0x2028);

const cases: Case[] = [
	// Basic -------------------------------------------------------------------------------
	{ name: 'root', selector: '$', document: ['first', 'second'], result: [['first', 'second']], paths: ['$'] },
	{ name: 'no leading whitespace', selector: ' $', invalid: true },
	{ name: 'no trailing whitespace', selector: '$ ', invalid: true },
	{ name: 'name shorthand', selector: '$.a', document: ab, result: ['A'], paths: ["$['a']"] },
	{ name: 'name shorthand, extended unicode', selector: '$.☺', document: { '☺': 'A' }, result: ['A'] },
	{ name: 'name shorthand, supplementary plane', selector: '$.𝄞', document: { '𝄞': 1 }, result: [1] },
	{ name: 'name shorthand, underscore', selector: '$._', document: { _: 'A' }, result: ['A'] },
	{ name: 'name shorthand, digits after the first', selector: '$.a1', document: { a1: 1 }, result: [1] },
	{ name: 'name shorthand, symbol', selector: '$.&', invalid: true },
	{ name: 'name shorthand, number', selector: '$.1', invalid: true },
	{ name: 'name shorthand, hyphen', selector: '$.a-b', invalid: true },
	{ name: 'name shorthand, DEL', selector: '$.\x7f', invalid: true },
	{ name: 'name shorthand, absent data', selector: '$.c', document: ab, result: [] },
	{ name: 'name shorthand, array data', selector: '$.a', document: ['first'], result: [] },
	{ name: 'name shorthand, no inherited members', selector: '$.constructor', document: {}, result: [] },
	{ name: 'dot then bracket', selector: "$.['a']", invalid: true },
	{
		name: 'wildcard shorthand, object data',
		selector: '$.*',
		document: ab,
		result: ['A', 'B'],
		paths: ["$['a']", "$['b']"],
	},
	{
		name: 'wildcard shorthand, array data',
		selector: '$.*',
		document: ['first', 'second'],
		result: ['first', 'second'],
	},
	{
		name: 'wildcard selector, array data',
		selector: '$[*]',
		document: ['first', 'second'],
		result: ['first', 'second'],
	},
	{ name: 'wildcard shorthand, primitive data', selector: '$.*', document: 42, result: [] },
	{
		name: 'wildcard shorthand, then name shorthand',
		selector: '$.*.a',
		document: { x: { a: 'Ax', b: 'Bx' }, y: { a: 'Ay', b: 'By' } },
		result: ['Ax', 'Ay'],
	},
	{ name: 'multiple selectors', selector: '$[0,2]', document: [0, 1, 2, 3], result: [0, 2] },
	{ name: 'multiple selectors, space instead of comma', selector: '$[0 2]', invalid: true },
	{
		name: 'multiple selectors, name and index, array data',
		selector: "$['a',1]",
		document: [0, 1],
		result: [1],
	},
	{
		name: 'multiple selectors, name and index, object data',
		selector: "$['a',1]",
		document: ab,
		result: ['A'],
	},
	{
		name: 'multiple selectors, wildcard and index',
		selector: '$[*,1]',
		document: [0, 1, 2],
		result: [0, 1, 2, 1],
	},
	{
		name: 'multiple selectors, wildcard and slice',
		selector: '$[*,0:2]',
		document: [0, 1, 2],
		result: [0, 1, 2, 0, 1],
	},
	{ name: 'multiple selectors, duplicate index', selector: '$[1,1]', document: [0, 1], result: [1, 1] },
	{ name: 'empty segment', selector: '$[]', invalid: true },
	{ name: 'selector, leading comma', selector: '$[,0]', invalid: true },
	{ name: 'selector, trailing comma', selector: '$[0,]', invalid: true },
	{ name: 'unclosed bracket', selector: '$[0', invalid: true },
	{
		name: 'descendant segment, index',
		selector: '$..[0]',
		document: [[1, 2], [3]],
		result: [[1, 2], 1, 3],
		paths: ['$[0]', '$[0][0]', '$[1][0]'],
	},
	{
		name: 'descendant segment, name shorthand',
		selector: '$..a',
		document: { o: [{ a: 'b' }, { a: 'c' }] },
		result: ['b', 'c'],
	},
	{
		name: 'descendant segment, nested names',
		selector: '$..a',
		document: { a: { a: 1 } },
		result: [{ a: 1 }, 1],
		paths: ["$['a']", "$['a']['a']"],
	},
	{
		name: 'descendant segment, wildcard shorthand',
		selector: '$..*',
		document: { a: [1, { b: 2 }] },
		result: [[1, { b: 2 }], 1, { b: 2 }, 2],
		paths: ["$['a']", "$['a'][0]", "$['a'][1]", "$['a'][1]['b']"],
	},
	{
		name: 'descendant segment, multiple selectors',
		selector: "$..['a','d']",
		document: [
			{ a: 'b', d: 'e' },
			{ a: 'c', d: 'f' },
		],
		result: ['b', 'e', 'c', 'f'],
	},
	{
		name: 'descendant segment, object traversal, multiple selectors',
		selector: "$..['a','d']",
		document: { x: { a: 'b', d: 'e' }, y: { a: 'c', d: 'f' } },
		result: ['b', 'e', 'c', 'f'],
	},
	{ name: 'descendant segment, primitive data', selector: '$..a', document: 1, result: [] },
	{ name: 'bald descendant segment', selector: '$..', invalid: true },
	{ name: 'three dots', selector: '$...a', invalid: true },
	{ name: 'current node identifier without filter selector', selector: '$[@.a]', invalid: true },
	{ name: 'root node identifier in brackets without filter selector', selector: '$[$.a]', invalid: true },
	{ name: 'unquoted name in brackets', selector: '$[a]', invalid: true },
	{ name: 'query not starting with $', selector: '@.a', invalid: true },

	// Name selector -------------------------------------------------------------------------
	{ name: 'name selector, double quotes', selector: '$["a"]', document: ab, result: ['A'] },
	{ name: 'name selector, single quotes', selector: "$['a']", document: ab, result: ['A'] },
	{ name: 'name selector, double quotes, absent data', selector: '$["c"]', document: ab, result: [] },
	{ name: 'name selector, double quotes, array data', selector: '$["a"]', document: ['first'], result: [] },
	{
		name: 'name selector, double quotes, escaped double quote',
		selector: '$["\\""]',
		document: { '"': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, escaped reverse solidus',
		selector: '$["\\\\"]',
		document: { '\\': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, escaped solidus',
		selector: '$["\\/"]',
		document: { '/': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, escaped backspace',
		selector: '$["\\b"]',
		document: { '\b': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, escaped line feed',
		selector: '$["\\n"]',
		document: { '\n': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, escaped tab',
		selector: '$["\\t"]',
		document: { '\t': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, escaped ☺, lower case hex',
		selector: '$["\\u263a"]',
		document: { '☺': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, escaped ☺, upper case hex',
		selector: '$["\\u263A"]',
		document: { '☺': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, surrogate pair 𝄞',
		selector: '$["\\uD834\\uDD1E"]',
		document: { '𝄞': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, surrogate pair 😀',
		selector: '$["\\uD83D\\uDE00"]',
		document: { '😀': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, supplementary plane character',
		selector: '$["𝄞"]',
		document: { '𝄞': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, escaped NUL',
		selector: '$["\\u0000"]',
		document: { '\u0000': 'A' },
		result: ['A'],
	},
	{ name: 'name selector, double quotes, embedded U+0001', selector: '$["\x01"]', invalid: true },
	{ name: 'name selector, double quotes, embedded line feed', selector: '$["\n"]', invalid: true },
	{
		name: 'name selector, double quotes, embedded U+007F',
		selector: '$["\x7f"]',
		document: { '\x7f': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, invalid escaped single quote',
		selector: '$["\\\'"]',
		invalid: true,
	},
	{ name: 'name selector, double quotes, incomplete escape', selector: '$["\\"]', invalid: true },
	{ name: 'name selector, double quotes, unknown escape', selector: '$["\\x41"]', invalid: true },
	{ name: 'name selector, double quotes, short \\u escape', selector: '$["\\u26"]', invalid: true },
	{ name: 'name selector, double quotes, lone low surrogate', selector: '$["\\uDC00"]', invalid: true },
	{ name: 'name selector, double quotes, lone high surrogate', selector: '$["\\uD800"]', invalid: true },
	{
		name: 'name selector, double quotes, high surrogate after high surrogate',
		selector: '$["\\uD800\\uD800"]',
		invalid: true,
	},
	{
		name: 'name selector, double quotes, before high surrogates',
		selector: '$["\\uD7FF\\uD7FF"]',
		document: { '\uD7FF\uD7FF': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, double quotes, after low surrogates',
		selector: '$["\\uE000\\uE000"]',
		document: { '\uE000\uE000': 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, single quotes, escaped single quote',
		selector: "$['\\'']",
		document: { "'": 'A' },
		result: ['A'],
	},
	{
		name: 'name selector, single quotes, unescaped double quote',
		selector: `$['"']`,
		document: { '"': 'A' },
		result: ['A'],
	},
	{ name: 'name selector, single quotes, invalid escaped double quote', selector: `$['\\"']`, invalid: true },
	{ name: 'name selector, single quotes, unclosed', selector: "$['a'", invalid: true },
	{
		name: 'name selector, empty string',
		selector: "$['']",
		document: { '': 'A', a: 'B' },
		result: ['A'],
		paths: ["$['']"],
	},

	// Index selector -------------------------------------------------------------------------
	{
		name: 'index selector, first element',
		selector: '$[0]',
		document: ['first', 'second'],
		result: ['first'],
		paths: ['$[0]'],
	},
	{
		name: 'index selector, second element',
		selector: '$[1]',
		document: ['first', 'second'],
		result: ['second'],
	},
	{ name: 'index selector, out of bound', selector: '$[2]', document: ['first', 'second'], result: [] },
	{
		name: 'index selector, negative',
		selector: '$[-1]',
		document: ['first', 'second'],
		result: ['second'],
		paths: ['$[1]'],
	},
	{
		name: 'index selector, more negative',
		selector: '$[-2]',
		document: ['first', 'second'],
		result: ['first'],
	},
	{
		name: 'index selector, negative out of bound',
		selector: '$[-3]',
		document: ['first', 'second'],
		result: [],
	},
	{ name: 'index selector, on object', selector: '$[0]', document: { '0': 'A' }, result: [] },
	{
		name: 'index selector, spaces inside brackets',
		selector: '$[ 0 ]',
		document: ['first'],
		result: ['first'],
	},
	{
		name: 'index selector, max exact index',
		selector: '$[9007199254740991]',
		document: ['first'],
		result: [],
	},
	{
		name: 'index selector, min exact index',
		selector: '$[-9007199254740991]',
		document: ['first'],
		result: [],
	},
	{ name: 'index selector, max exact index + 1', selector: '$[9007199254740992]', invalid: true },
	{ name: 'index selector, min exact index - 1', selector: '$[-9007199254740992]', invalid: true },
	{
		name: 'index selector, overflowing index',
		selector: '$[231584178474632390847141970017375815706539969331281128078915168015826259279872]',
		invalid: true,
	},
	{ name: 'index selector, leading 0', selector: '$[00]', invalid: true },
	{ name: 'index selector, leading -0', selector: '$[-0]', invalid: true },
	{ name: 'index selector, decimal', selector: '$[1.0]', invalid: true },
	{ name: 'index selector, plus sign', selector: '$[+1]', invalid: true },

	// Slice selector -------------------------------------------------------------------------
	{ name: 'slice selector', selector: '$[1:3]', document: digits, result: [1, 2], paths: ['$[1]', '$[2]'] },
	{ name: 'slice selector, no end', selector: '$[5:]', document: digits, result: [5, 6, 7, 8, 9] },
	{ name: 'slice selector, no start', selector: '$[:2]', document: digits, result: [0, 1] },
	{ name: 'slice selector, colon only', selector: '$[:]', document: [0, 1], result: [0, 1] },
	{ name: 'slice selector, two colons', selector: '$[::]', document: [0, 1], result: [0, 1] },
	{ name: 'slice selector, with step', selector: '$[1:5:2]', document: digits, result: [1, 3] },
	{ name: 'slice selector, with negative step', selector: '$[5:1:-2]', document: digits, result: [5, 3] },
	{ name: 'slice selector, negative step only', selector: '$[::-1]', document: [0, 1, 2], result: [2, 1, 0] },
	{
		name: 'slice selector, negative step, every other',
		selector: '$[::-2]',
		document: digits,
		result: [9, 7, 5, 3, 1],
	},
	{
		name: 'slice selector, negative step, end only',
		selector: '$[:2:-1]',
		document: digits,
		result: [9, 8, 7, 6, 5, 4, 3],
	},
	{ name: 'slice selector, step 0', selector: '$[1:3:0]', document: digits, result: [] },
	{ name: 'slice selector, negative start', selector: '$[-3:]', document: digits, result: [7, 8, 9] },
	{ name: 'slice selector, negative end', selector: '$[:-8]', document: digits, result: [0, 1] },
	{
		name: 'slice selector, negative range, negative step',
		selector: '$[-1:-3:-1]',
		document: digits,
		result: [9, 8],
	},
	{ name: 'slice selector, start after end', selector: '$[3:1]', document: digits, result: [] },
	{ name: 'slice selector, large end', selector: '$[8:100]', document: digits, result: [8, 9] },
	{
		name: 'slice selector, excessively large to value',
		selector: '$[2:113667776004]',
		document: digits,
		result: [2, 3, 4, 5, 6, 7, 8, 9],
	},
	{
		name: 'slice selector, excessively small from value',
		selector: '$[-113667776004:1]',
		document: digits,
		result: [0],
	},
	{
		name: 'slice selector, excessively large step',
		selector: '$[1:10:113667776004]',
		document: digits,
		result: [1],
	},
	{
		name: 'slice selector, excessively small step',
		selector: '$[-1:-10:-113667776004]',
		document: digits,
		result: [9],
	},
	{ name: 'slice selector, on object', selector: '$[0:2]', document: { '0': 1, '1': 2 }, result: [] },
	{ name: 'slice selector, spaces', selector: '$[1 :5: 2]', document: digits, result: [1, 3] },
	{
		name: 'slice selector, overflowing to value',
		selector: '$[2:231584178474632390847141970017375815706539969331281128078915168015826259279872]',
		invalid: true,
	},
	{ name: 'slice selector, start, leading 0', selector: '$[01:]', invalid: true },
	{ name: 'slice selector, start, -0', selector: '$[-0:]', invalid: true },
	{ name: 'slice selector, step, -0', selector: '$[1:2:-0]', invalid: true },
	{ name: 'slice selector, decimal step', selector: '$[1:2:1.5]', invalid: true },

	// Filter selector -----------------------------------------------------------------------
	{
		name: 'filter, existence',
		selector: '$[?@.a]',
		document: [{ a: 'b', d: 'e' }, { b: 'c', d: 'f' }, { a: null }],
		result: [{ a: 'b', d: 'e' }, { a: null }],
		paths: ['$[0]', '$[2]'],
	},
	{
		name: 'filter, existence, negated',
		selector: '$[?!@.a]',
		document: [{ a: 1 }, { b: 2 }],
		result: [{ b: 2 }],
	},
	{
		name: 'filter, equals string, single quotes',
		selector: "$[?@.a=='b']",
		document: [
			{ a: 'b', d: 'e' },
			{ a: 'c', d: 'f' },
		],
		result: [{ a: 'b', d: 'e' }],
	},
	{
		name: 'filter, equals string, double quotes, spaces',
		selector: '$[? @.a == "b" ]',
		document: [{ a: 'b' }, { a: 'c' }],
		result: [{ a: 'b' }],
	},
	{
		name: 'filter, equals number',
		selector: '$[?@.a==1]',
		document: [{ a: 1 }, { a: 2 }, { a: '1' }],
		result: [{ a: 1 }],
	},
	{
		name: 'filter, equals number, decimal fraction',
		selector: '$[?@.a==1.0]',
		document: [{ a: 1 }],
		result: [{ a: 1 }],
	},
	{
		name: 'filter, equals number, exponent',
		selector: '$[?@.a==1e2]',
		document: [{ a: 100 }, { a: 1 }],
		result: [{ a: 100 }],
	},
	{
		name: 'filter, equals number, upper case exponent',
		selector: '$[?@.a==1E2]',
		document: [{ a: 100 }],
		result: [{ a: 100 }],
	},
	{
		name: 'filter, equals number, positive exponent',
		selector: '$[?@.a==1e+2]',
		document: [{ a: 100 }],
		result: [{ a: 100 }],
	},
	{
		name: 'filter, equals number, negative exponent',
		selector: '$[?@.a==1e-2]',
		document: [{ a: 0.01 }],
		result: [{ a: 0.01 }],
	},
	{
		name: 'filter, equals number, decimal fraction, exponent',
		selector: '$[?@.a==1.1e2]',
		document: [{ a: 110 }],
		result: [{ a: 110 }],
	},
	{
		name: 'filter, equals number, zero and negative zero',
		selector: '$[?@.a==-0]',
		document: [{ a: 0 }, { a: 1 }],
		result: [{ a: 0 }],
	},
	{
		name: 'filter, equals number, negative',
		selector: '$[?@.a==-1]',
		document: [{ a: -1 }, { a: 1 }],
		result: [{ a: -1 }],
	},
	{ name: 'filter, equals number, invalid plus', selector: '$[?@.a==+1]', invalid: true },
	{ name: 'filter, equals number, invalid minus space', selector: '$[?@.a==- 1]', invalid: true },
	{ name: 'filter, equals number, invalid double minus', selector: '$[?@.a==--1]', invalid: true },
	{ name: 'filter, equals number, invalid no int digit', selector: '$[?@.a==.1]', invalid: true },
	{ name: 'filter, equals number, invalid minus no int digit', selector: '$[?@.a==-.1]', invalid: true },
	{ name: 'filter, equals number, invalid 00', selector: '$[?@.a==00]', invalid: true },
	{ name: 'filter, equals number, invalid leading 0', selector: '$[?@.a==01]', invalid: true },
	{ name: 'filter, equals number, invalid no fractional digit', selector: '$[?@.a==1.]', invalid: true },
	{ name: 'filter, equals number, invalid no fractional digit e', selector: '$[?@.a==1.e1]', invalid: true },
	{ name: 'filter, equals number, invalid no e digit', selector: '$[?@.a==1e]', invalid: true },
	{ name: 'filter, equals number, invalid exponent minus', selector: '$[?@.a==1e-]', invalid: true },
	{
		name: 'filter, equals true',
		selector: '$[?@.a==true]',
		document: [{ a: true }, { a: 1 }],
		result: [{ a: true }],
	},
	{
		name: 'filter, equals false',
		selector: '$[?@.a==false]',
		document: [{ a: false }, { a: 0 }],
		result: [{ a: false }],
	},
	{
		name: 'filter, equals null',
		selector: '$[?@.a==null]',
		document: [{ a: null }, { a: 0 }, { b: 1 }],
		result: [{ a: null }],
	},
	{
		name: 'filter, equals null, absent from data',
		selector: '$[?@.a==null]',
		document: [{ d: 'e' }, { a: 'c', d: 'f' }],
		result: [],
	},
	{ name: 'filter, true, incorrectly capitalized', selector: '$[?@==True]', invalid: true },
	{ name: 'filter, null, incorrectly capitalized', selector: '$[?@==NULL]', invalid: true },
	{
		name: 'filter, not-equals',
		selector: '$[?@.a!=1]',
		document: [{ a: 1 }, { a: '1' }, { b: 1 }],
		result: [{ a: '1' }, { b: 1 }],
	},
	{
		name: 'filter, equals, two absent members',
		selector: '$[?@.x==@.y]',
		document: [{ a: 1 }, { x: 1 }],
		result: [{ a: 1 }],
	},
	{
		name: 'filter, not-equals, two absent members',
		selector: '$[?@.x!=@.y]',
		document: [{ a: 1 }],
		result: [],
	},
	{
		name: 'filter, less than or equal, two absent members',
		selector: '$[?@.x<=@.y]',
		document: [{ a: 1 }],
		result: [{ a: 1 }],
	},
	{
		name: 'filter, less than, two absent members',
		selector: '$[?@.x<@.y]',
		document: [{ a: 1 }],
		result: [],
	},
	{
		name: 'filter, equals, deep structures',
		selector: '$[?@.a==@.b]',
		document: [
			{ a: { x: 1, y: [1, 2] }, b: { y: [1, 2], x: 1 } },
			{ a: [1], b: [1, 2] },
			{ a: { x: 1 }, b: { x: 1, y: 2 } },
		],
		result: [{ a: { x: 1, y: [1, 2] }, b: { y: [1, 2], x: 1 } }],
	},
	{
		name: 'filter, less than, string',
		selector: "$[?@.a<'c']",
		document: [{ a: 1 }, { a: 'b' }, { a: 'd' }, { a: 'c' }],
		result: [{ a: 'b' }],
	},
	{
		name: 'filter, less than or equal, string',
		selector: "$[?@.a<='c']",
		document: [{ a: 'b' }, { a: 'd' }, { a: 'c' }],
		result: [{ a: 'b' }, { a: 'c' }],
	},
	{
		name: 'filter, greater than, number',
		selector: '$[?@.a>1]',
		document: [{ a: 1 }, { a: 2 }, { a: '3' }],
		result: [{ a: 2 }],
	},
	{
		name: 'filter, greater than or equal, number',
		selector: '$[?@.a>=2]',
		document: [{ a: 1 }, { a: 2 }, { a: 3 }],
		result: [{ a: 2 }, { a: 3 }],
	},
	{
		name: 'filter, less than, booleans',
		selector: '$[?@.a<true]',
		document: [{ a: false }, { a: true }],
		result: [],
	},
	{
		name: 'filter, less than or equal, booleans',
		selector: '$[?@.a<=true]',
		document: [{ a: false }, { a: true }],
		result: [{ a: true }],
	},
	{ name: 'filter, less than, objects', selector: '$[?@.a<@.b]', document: [{ a: {}, b: {} }], result: [] },
	{
		name: 'filter, string comparison by code point',
		selector: "$[?@ > '\\uE000']",
		document: ['😀', '\uE000', 'a'],
		result: ['😀'],
	},
	{
		name: 'filter, and binds more tightly than or',
		selector: '$[?@.a==1 || @.b==2 && @.c==3]',
		document: [{ a: 1 }, { b: 2 }, { b: 2, c: 3 }],
		result: [{ a: 1 }, { b: 2, c: 3 }],
	},
	{
		name: 'filter, group terms, left',
		selector: '$[?(@.a==1 || @.b==2) && @.c==3]',
		document: [{ a: 1 }, { b: 2 }, { b: 2, c: 3 }],
		result: [{ b: 2, c: 3 }],
	},
	{
		name: 'filter, group terms, right',
		selector: '$[?@.a && (@.b || @.c)]',
		document: [{ a: 1 }, { a: 1, b: 1 }, { a: 1, c: 1 }, { b: 1 }],
		result: [
			{ a: 1, b: 1 },
			{ a: 1, c: 1 },
		],
	},
	{
		name: 'filter, not, parenthesised comparison',
		selector: '$[?!(@.a==1)]',
		document: [{ a: 1 }, { a: 2 }],
		result: [{ a: 2 }],
	},
	{ name: 'filter, not without parens before comparison', selector: '$[?!@.a==1]', invalid: true },
	{ name: 'filter, parenthesised expression compared', selector: '$[?(@.a)==1]', invalid: true },
	{ name: 'filter, single equals', selector: '$[?@.a=1]', invalid: true },
	{ name: 'filter, single ampersand', selector: '$[?@.a & @.b]', invalid: true },
	{ name: 'filter, word and', selector: '$[?@.a and @.b]', invalid: true },
	{
		name: 'filter, nested',
		selector: '$[?@[?@.b]]',
		document: [[{ b: 1 }], [{ c: 1 }], { x: { b: 2 } }],
		result: [[{ b: 1 }], { x: { b: 2 } }],
	},
	{
		name: 'filter, object data',
		selector: '$[?@<3]',
		document: { a: 1, b: 2, c: 3 },
		result: [1, 2],
		paths: ["$['a']", "$['b']"],
	},
	{ name: 'filter, primitive data', selector: '$[?@.a]', document: 1, result: [] },
	{
		name: 'filter, absolute singular query',
		selector: '$.l[?@.a==$.x]',
		document: { x: 5, l: [{ a: 5 }, { a: 6 }] },
		result: [{ a: 5 }],
	},
	{ name: 'filter, absolute existence', selector: '$[?$.x]', document: { x: 1, y: 2 }, result: [1, 2] },
	{
		name: 'filter, non-singular existence, wildcard',
		selector: '$[?@.*]',
		document: [1, [], [2], {}, { a: 3 }],
		result: [[2], { a: 3 }],
	},
	{
		name: 'filter, non-singular existence, multiple',
		selector: "$[?@[0, 0, 'a']]",
		document: [1, [], [2], [42], {}, { a: 3 }],
		result: [[2], [42], { a: 3 }],
	},
	{
		name: 'filter, non-singular existence, slice',
		selector: '$[?@[0:2]]',
		document: [1, [], [2], [42, 43], {}, { a: 3 }],
		result: [[2], [42, 43]],
	},
	{
		name: 'filter, non-singular existence, negated',
		selector: '$[?!@.*]',
		document: [1, [], [2], {}, { a: 3 }],
		result: [1, [], {}],
	},
	{ name: 'filter, relative non-singular query, wildcard, equal', selector: '$[?@.*==42]', invalid: true },
	{ name: 'filter, relative non-singular query, index, equal', selector: '$[?@[0, 0]==42]', invalid: true },
	{ name: 'filter, relative non-singular query, slice, equal', selector: '$[?@[0:0]==42]', invalid: true },
	{ name: 'filter, relative non-singular query, descendant, equal', selector: '$[?@..a==42]', invalid: true },
	{ name: 'filter, absolute non-singular query, wildcard', selector: '$[?$.*==42]', invalid: true },
	{
		name: 'filter, multiple selectors',
		selector: '$[?@.a,?@.b]',
		document: [
			{ a: 'b', d: 'e' },
			{ b: 'c', d: 'f' },
		],
		result: [
			{ a: 'b', d: 'e' },
			{ b: 'c', d: 'f' },
		],
	},
	{
		name: 'filter, multiple selectors, overlapping',
		selector: '$[?@.a,?@.d]',
		document: [
			{ a: 'b', d: 'e' },
			{ b: 'c', d: 'f' },
		],
		result: [
			{ a: 'b', d: 'e' },
			{ a: 'b', d: 'e' },
			{ b: 'c', d: 'f' },
		],
	},
	{
		name: 'filter, string literal, single quote in double quotes',
		selector: `$[?@ == "quoted' literal"]`,
		document: ["quoted' literal", 'a', "quoted\\' literal"],
		result: ["quoted' literal"],
	},
	{
		name: 'filter, string literal, escaped single quote in single quotes',
		selector: "$[?@ == 'quoted\\' literal']",
		document: ["quoted' literal", 'a'],
		result: ["quoted' literal"],
	},
	{
		name: 'filter, string literal, escaped double quote in double quotes',
		selector: '$[?@ == "quoted\\" literal"]',
		document: ['quoted" literal', 'a'],
		result: ['quoted" literal'],
	},
	{ name: 'filter, literal true must be compared', selector: '$[?true]', invalid: true },
	{ name: 'filter, literal false must be compared', selector: '$[?false]', invalid: true },
	{ name: 'filter, literal string must be compared', selector: "$[?'abc']", invalid: true },
	{ name: 'filter, literal int must be compared', selector: '$[?2]', invalid: true },
	{ name: 'filter, literal float must be compared', selector: '$[?2.2]', invalid: true },
	{ name: 'filter, literal null must be compared', selector: '$[?null]', invalid: true },
	{ name: 'filter, and, literals, must be compared', selector: '$[?true && false]', invalid: true },
	{ name: 'filter, or, literals, must be compared', selector: '$[?true || false]', invalid: true },
	{
		name: 'filter, and, right hand literal, must be compared',
		selector: '$[?true == false && false]',
		invalid: true,
	},
	{ name: 'filter, comparison of two literals', selector: '$[?1==1]', document: [1, 2], result: [1, 2] },
	{ name: 'filter, unknown name', selector: '$[?a==1]', invalid: true },
	{ name: 'filter, missing expression', selector: '$[?]', invalid: true },
	{ name: 'filter, unclosed parenthesis', selector: '$[?(@.a]', invalid: true },

	// Whitespace ----------------------------------------------------------------------------
	{
		name: 'whitespace, filter, newline between question mark and expression',
		selector: '$[?\n@.a]',
		document: [{ a: 1 }],
		result: [{ a: 1 }],
	},
	{
		name: 'whitespace, filter, space between parenthesis and expression',
		selector: '$[?( @.a )]',
		document: [{ a: 1 }],
		result: [{ a: 1 }],
	},
	{
		name: 'whitespace, filter, space between @ and dot',
		selector: '$[?@ .a]',
		document: [{ a: 1 }, {}],
		result: [{ a: 1 }],
	},
	{ name: 'whitespace, filter, space between dot and name', selector: '$[?@. a]', invalid: true },
	{
		name: 'whitespace, functions, space between function name and parenthesis',
		selector: '$[?count (@.*)==1]',
		invalid: true,
	},
	{
		name: 'whitespace, functions, space between parenthesis and arg',
		selector: '$[?count( @.* )==1]',
		document: [[1], [1, 2]],
		result: [[1]],
	},
	{
		name: 'whitespace, functions, space between arg and comma',
		selector: "$[?search(@ ,'[a-z]+')]",
		document: ['foo', '123'],
		result: ['foo'],
	},
	{
		name: 'whitespace, operators, space between logical not and test expression',
		selector: '$[?! @.a]',
		document: [{ a: 1 }, {}],
		result: [{}],
	},
	{
		name: 'whitespace, operators, space between logical not and parenthesized expression',
		selector: "$[?! (@.a=='b')]",
		document: [{ a: 'b' }, { a: 'c' }],
		result: [{ a: 'c' }],
	},
	{
		name: 'whitespace, selectors, space between root and bracket',
		selector: "$ ['a']",
		document: ab,
		result: ['A'],
	},
	{
		name: 'whitespace, selectors, space between bracket and bracket',
		selector: "$['a'] ['b']",
		document: { a: { b: 1 } },
		result: [1],
	},
	{
		name: 'whitespace, selectors, space between root and dot',
		selector: '$ .a',
		document: ab,
		result: ['A'],
	},
	{
		name: 'whitespace, selectors, newline between root and dot',
		selector: '$\n.a',
		document: ab,
		result: ['A'],
	},
	{ name: 'whitespace, selectors, space between dot and name', selector: '$. a', invalid: true },
	{
		name: 'whitespace, selectors, space between recursive descent and name',
		selector: '$.. a',
		invalid: true,
	},
	{
		name: 'whitespace, selectors, space between bracket and selector',
		selector: "$[ 'a']",
		document: ab,
		result: ['A'],
	},
	{
		name: 'whitespace, selectors, space between selector and comma',
		selector: "$['a' ,'b']",
		document: ab,
		result: ['A', 'B'],
	},

	// Functions -----------------------------------------------------------------------------
	{
		name: 'functions, length, string, array and object data',
		selector: '$[?length(@.a)==3]',
		document: [
			{ a: 'ab☺' },
			{ a: 'ab' },
			{ a: [1, 2, 3] },
			{ a: { x: 1, y: 2, z: 3 } },
			{ a: 3 },
			{ a: '😀😀😀' },
		],
		result: [{ a: 'ab☺' }, { a: [1, 2, 3] }, { a: { x: 1, y: 2, z: 3 } }, { a: '😀😀😀' }],
	},
	{
		name: 'functions, length, string data, unicode',
		selector: '$[?length(@)==2]',
		document: ['☺', '☺☺', '☺☺☺', 'ж', 'жж', 'жжж', '磨', '阿美', '形声字'],
		result: ['☺☺', 'жж', '阿美'],
	},
	{ name: 'functions, length, number arg', selector: '$[?length(1)>=2]', document: [1, 2], result: [] },
	{ name: 'functions, length, true arg', selector: '$[?length(true)>=2]', document: [1, 2], result: [] },
	{ name: 'functions, length, null arg', selector: '$[?length(null)>=2]', document: [1, 2], result: [] },
	{
		name: 'functions, length, string literal arg',
		selector: "$[?length('abc')==3]",
		document: [1, 2],
		result: [1, 2],
	},
	{ name: 'functions, length, result must be compared', selector: '$[?length(@.a)]', invalid: true },
	{ name: 'functions, length, non-singular query arg', selector: '$[?length(@.*)<3]', invalid: true },
	{ name: 'functions, length, logical arg', selector: '$[?length(@.a==1)==1]', invalid: true },
	{ name: 'functions, length, parenthesised arg', selector: '$[?length((@.a))==1]', invalid: true },
	{
		name: 'functions, length, arg is special nothing',
		selector: '$[?length(value(@.a))>0]',
		document: [{ a: 'ab' }, { c: 'd' }],
		result: [{ a: 'ab' }],
	},
	{
		name: 'functions, length, arg is a function expression',
		selector: '$.values[?length(@.a)==length(value($..c))]',
		document: { c: 'cd', values: [{ a: 'ab' }, { a: 'd' }] },
		result: [{ a: 'ab' }],
	},
	{
		name: 'filter, equals, special nothing',
		selector: '$.values[?length(@.a) == value($..c)]',
		document: { c: 'cd', values: [{ a: 'ab' }, { c: 'd' }, { a: null }] },
		result: [{ c: 'd' }, { a: null }],
	},
	{
		name: 'functions, count, count function',
		selector: '$[?count(@.*)==2]',
		document: [{ a: 1, b: 2 }, { a: 1 }, [1, 2], 'ab'],
		result: [{ a: 1, b: 2 }, [1, 2]],
	},
	{
		name: 'functions, count, single-node arg',
		selector: '$[?count(@.a)>1]',
		document: [{ a: [1, 2, 3] }, { a: [1], d: 'f' }, { a: 1, d: 'f' }],
		result: [],
	},
	{
		name: 'functions, count, multiple-selector arg',
		selector: "$[?count(@['a','d'])>1]",
		document: [{ a: [1, 2, 3] }, { a: [1], d: 'f' }, { a: 1, d: 'f' }],
		result: [
			{ a: [1], d: 'f' },
			{ a: 1, d: 'f' },
		],
	},
	{
		name: 'functions, count, descendants',
		selector: '$[?count(@..*)>2]',
		document: [[1, [2]], [1]],
		result: [[1, [2]]],
	},
	{ name: 'functions, count, non-query arg, number', selector: '$[?count(1)>2]', invalid: true },
	{ name: 'functions, count, non-query arg, string', selector: "$[?count('string')>2]", invalid: true },
	{ name: 'functions, count, non-query arg, null', selector: '$[?count(null)>2]', invalid: true },
	{ name: 'functions, count, result must be compared', selector: '$[?count(@..*)]', invalid: true },
	{ name: 'functions, count, no params', selector: '$[?count()==1]', invalid: true },
	{ name: 'functions, count, too many params', selector: '$[?count(@.a,1)==1]', invalid: true },
	{ name: 'functions, count, value arg', selector: '$[?count(value(@.a))==1]', invalid: true },
	{
		name: 'functions, match, found match',
		selector: "$[?match(@.a, 'a.*')]",
		document: [{ a: 'ab' }, { a: 'ba' }, { b: 'ab' }],
		result: [{ a: 'ab' }],
	},
	{
		name: 'functions, match, whole string only',
		selector: "$[?match(@.a, 'a.c')]",
		document: [{ a: 'abc' }, { a: 'xabcx' }, { a: 'a\nc' }],
		result: [{ a: 'abc' }],
	},
	{
		name: 'functions, search, anywhere in the string',
		selector: "$[?search(@.a, 'a.c')]",
		document: [{ a: 'abc' }, { a: 'xabcx' }, { a: 'a\nc' }],
		result: [{ a: 'abc' }, { a: 'xabcx' }],
	},
	{
		name: 'functions, match, dot matcher on line separator',
		selector: "$[?match(@, '.')]",
		document: [U2028, '\r', '\n', true, [], {}],
		result: [U2028],
	},
	{
		name: 'functions, match, dot in character class',
		selector: "$[?match(@, 'a[.b]c')]",
		document: ['abc', 'a.c', 'axc'],
		result: ['abc', 'a.c'],
	},
	{
		name: 'functions, match, escaped dot',
		selector: "$[?match(@, 'a\\\\.c')]",
		document: ['abc', 'a.c', 'axc'],
		result: ['a.c'],
	},
	{
		name: 'functions, match, escaped backslash before dot',
		selector: "$[?match(@, 'a\\\\\\\\.c')]",
		document: ['abc', 'a.c', 'axc', `a\\${U2028}c`],
		result: [`a\\${U2028}c`],
	},
	{
		name: 'functions, match, escaped left square bracket',
		selector: "$[?match(@, 'a\\\\[.c')]",
		document: ['abc', 'a.c', `a[${U2028}c`],
		result: [`a[${U2028}c`],
	},
	{
		name: 'functions, match, escaped right square bracket',
		selector: "$[?match(@, 'a[\\\\].]c')]",
		document: ['abc', 'a.c', `a${U2028}c`, 'a]c'],
		result: ['a.c', 'a]c'],
	},
	{
		name: 'functions, match, explicit caret',
		selector: "$[?match(@, '^ab.*')]",
		document: ['abc', 'axc', 'ab', 'xab'],
		result: ['abc', 'ab'],
	},
	{
		name: 'functions, match, explicit dollar',
		selector: "$[?match(@, '.*bc$')]",
		document: ['abc', 'axc', 'ab', 'abcx'],
		result: ['abc'],
	},
	{
		name: 'functions, match, unicode char class, uppercase',
		selector: "$[?match(@, '\\\\p{Lu}')]",
		document: ['ж', 'Ж', '1', 'жЖ', true, [], {}],
		result: ['Ж'],
	},
	{
		name: 'functions, match, unicode char class negated, uppercase',
		selector: "$[?match(@, '\\\\P{Lu}')]",
		document: ['ж', 'Ж', '1', true, [], {}],
		result: ['ж', '1'],
	},
	{
		name: 'functions, match, unicode char class, uppercase, surrogate pair',
		selector: "$[?match(@, 'a\\\\p{Lu}b')]",
		document: ['a𝐀b', 'ab'],
		result: ['a𝐀b'],
	},
	{
		name: 'functions, match, regex from the document',
		selector: '$.values[?match(@, $.regex)]',
		document: { regex: 'b.?b', values: ['abc', 'bcd', 'bab', 'bba', 'bbab', 'b', true, [], {}] },
		result: ['bab'],
	},
	{
		name: 'functions, search, regex from the document',
		selector: '$.values[?search(@, $.regex)]',
		document: { regex: 'b.?b', values: ['abc', 'bcd', 'bab', 'bba', 'bbab', 'b', true, [], {}] },
		result: ['bab', 'bba', 'bbab'],
	},
	{
		name: 'functions, match, arg is a function expression',
		selector: "$.values[?match(@.a, value($..['regex']))]",
		document: { regex: 'a.*', values: [{ a: 'ab' }, { a: 'ba' }] },
		result: [{ a: 'ab' }],
	},
	{
		name: "functions, match, don't select match",
		selector: "$[?!match(@.a, 'a.*')]",
		document: [{ a: 'ab' }, { a: 'ba' }],
		result: [{ a: 'ba' }],
	},
	{
		name: 'functions, match, non-string first arg',
		selector: "$[?match(1, 'a.*')]",
		document: [1],
		result: [],
	},
	{
		name: 'functions, match, non-string second arg',
		selector: '$[?match(@.a, 1)]',
		document: [{ a: 'ab' }],
		result: [],
	},
	{
		name: 'functions, match, invalid regex',
		selector: "$[?match(@, 'a(')]",
		document: ['a(', 'a'],
		result: [],
	},
	{
		name: 'functions, match, not I-Regexp (\\d)',
		selector: "$[?match(@, '\\\\d')]",
		document: ['1'],
		result: [],
	},
	{
		name: 'functions, match, not I-Regexp (lazy quantifier)',
		selector: "$[?match(@, 'a*?')]",
		document: ['a'],
		result: [],
	},
	{
		name: 'functions, match, result cannot be compared',
		selector: "$[?match(@.a, 'a.*')==true]",
		invalid: true,
	},
	{ name: 'functions, match, too few params', selector: '$[?match(@.a)==1]', invalid: true },
	{ name: 'functions, match, too many params', selector: "$[?match(@.a,'a','b')]", invalid: true },
	{ name: 'functions, match, non-singular arg', selector: "$[?match(@.*,'a')]", invalid: true },
	{
		name: 'functions, value, single-value nodelist',
		selector: '$[?value(@.*)==4]',
		document: [[4], { foo: 4 }, [5], { foo: 5 }, 4],
		result: [[4], { foo: 4 }],
	},
	{
		name: 'functions, value, multi-value nodelist',
		selector: '$[?value(@.*)==4]',
		document: [[4, 4], { foo: 4, bar: 4 }],
		result: [],
	},
	{
		name: 'functions, value, descendants',
		selector: "$[?value(@..color)=='red']",
		document: [{ a: { color: 'red' } }, { color: 'red', b: { color: 'red' } }, { color: 'blue' }],
		result: [{ a: { color: 'red' } }],
	},
	{ name: 'functions, value, too few params', selector: '$[?value()==4]', invalid: true },
	{ name: 'functions, value, too many params', selector: '$[?value(@.a,@.b)==4]', invalid: true },
	{ name: 'functions, value, result must be compared', selector: '$[?value(@.a)]', invalid: true },
	{ name: 'functions, value, literal arg', selector: '$[?value(1)==1]', invalid: true },
	{ name: 'functions, unknown function', selector: '$[?foo(@.a)]', invalid: true },
	{ name: 'functions, upper case name', selector: '$[?Length(@)==1]', invalid: true },
];

describe('RFC 9535 compliance cases', () => {
	for (const c of cases) {
		it(c.name, () => {
			if (c.invalid) {
				expect(() => parseJsonPath(c.selector)).toThrow(JsonPathError);
				return;
			}
			const matches = queryJson(c.selector, c.document as JsonValue);
			expect(matches.map((m) => m.value)).toEqual(c.result);
			if (c.paths) expect(matches.map((m) => m.path)).toEqual(c.paths);
		});
	}
});

describe('the bookstore from RFC 9535', () => {
	const store = JSON.parse(SAMPLE) as JsonValue;
	const run = (query: string) => queryJson(query, store);
	const titles = (query: string) => run(query).map((m) => (m.value as { title: string }).title);

	it('matches the examples in the RFC', () => {
		expect(run('$.store.book[*].author').map((m) => m.value)).toEqual([
			'Nigel Rees',
			'Evelyn Waugh',
			'Herman Melville',
			'J. R. R. Tolkien',
		]);
		expect(run('$..author')).toHaveLength(4);
		expect(run('$.store.*').map((m) => m.path)).toEqual(["$['store']['book']", "$['store']['bicycle']"]);
		expect(run('$.store..price').map((m) => m.value)).toEqual([8.95, 12.99, 8.99, 22.99, 399]);
		expect(titles('$..book[2]')).toEqual(['Moby Dick']);
		expect(run('$..book[2]')[0]!.path).toBe("$['store']['book'][2]");
		expect(titles('$..book[-1]')).toEqual(['The Lord of the Rings']);
		expect(titles('$..book[0,1]')).toEqual(['Sayings of the Century', 'Sword of Honour']);
		expect(titles('$..book[:2]')).toEqual(['Sayings of the Century', 'Sword of Honour']);
		expect(titles('$..book[?@.isbn]')).toEqual(['Moby Dick', 'The Lord of the Rings']);
		expect(titles('$..book[?@.price<10]')).toEqual(['Sayings of the Century', 'Moby Dick']);
		expect(run('$..*')).toHaveLength(27);
	});

	it('runs every example on the page', () => {
		for (const example of EXAMPLES) expect(run(example.query).length, example.query).toBeGreaterThan(0);
		expect(run("$..book[?match(@.author, 'J.*|H.*')].author").map((m) => m.value)).toEqual([
			'Herman Melville',
			'J. R. R. Tolkien',
		]);
		expect(run('$..book[?count(@.isbn) == 0].title').map((m) => m.value)).toEqual([
			'Sayings of the Century',
			'Sword of Honour',
		]);
	});
});

describe('normalized paths', () => {
	it('escape names as RFC 9535 section 2.7 requires', () => {
		const doc = { "it's": 1, 'a\\b': 2, '\n': 3, '\u000b': 4, '"': 5, '\u001f': 6, 'é😀': 7 };
		expect(queryJson('$.*', doc).map((m) => m.path)).toEqual([
			"$['it\\'s']",
			"$['a\\\\b']",
			"$['\\n']",
			"$['\\u000b']",
			`$['"']`,
			"$['\\u001f']",
			"$['é😀']",
		]);
	});

	it('use positive indexes', () => {
		expect(queryJson('$[-1][::-1]', [0, [1, 2]]).map((m) => m.path)).toEqual(['$[1][1]', '$[1][0]']);
	});
});

describe('syntax errors', () => {
	const error = (query: string) => {
		try {
			parseJsonPath(query);
		} catch (err) {
			if (err instanceof JsonPathError) return { message: err.message, position: err.position };
		}
		throw new Error(`no error for ${query}`);
	};

	it('say what is wrong and where', () => {
		expect(error('')).toEqual({
			message: 'The query is empty. A JSONPath query starts with $.',
			position: 0,
		});
		expect(error('store.book')).toEqual({ message: 'A JSONPath query starts with $, not “s”.', position: 0 });
		expect(error('@.a').message).toContain('@ only works inside a filter');
		expect(error('$.store.book[?@.price < ]')).toEqual({
			message: 'Expected @, $, a literal or a function, not “]”.',
			position: 24,
		});
		expect(error("$['a")).toEqual({ message: "Missing closing ' for this string.", position: 2 });
		expect(error('$[0')).toEqual({ message: 'Missing ] to close this [.', position: 1 });
		expect(error('$.store[book]')).toEqual({
			message: "Names in brackets need quotes: ['book'].",
			position: 8,
		});
		expect(error('$.1')).toEqual({
			message: "A name after “.” can't start with “1”. For an index, write [1…].",
			position: 2,
		});
		expect(error('$.my-key').message).toContain('After a segment comes');
		expect(error('$[?@.a = 1]').message).toBe(
			'Expected , or ] after a selector, not “=”. To compare, use ==.',
		);
		expect(error('$[?@.a & @.b]').message).toContain('For “and”, use &&.');
		expect(error('$[01]')).toEqual({ message: "Whole numbers can't have leading zeros.", position: 2 });
		expect(error('$[9007199254740992]').message).toBe(
			'9007199254740992 is out of range: the limit is ±9007199254740991.',
		);
		expect(error('$[?@.* == 1]')).toEqual({
			message:
				"@.* can select several nodes, so it can't be compared. Use a singular query (names and indexes only), or count() or value().",
			position: 3,
		});
		expect(error('$[?length(@)]').message).toBe(
			"length() returns a value, so it isn't a test on its own. Compare it instead, as in length(…) > 0.",
		);
		expect(error("$[?match(@, 'a') == true]").message).toBe(
			"match() returns true or false, so it can't be compared. Use it on its own as a test.",
		);
		expect(error('$[?count(1) > 0]')).toEqual({
			message: 'count() needs a query here, such as @.items[*] or @..name.',
			position: 9,
		});
		expect(error('$[?match(@.a)]')).toEqual({ message: 'match() takes 2 arguments, not 1.', position: 3 });
		expect(error('$[?size(@) > 1]').message).toBe(
			'Unknown function size(). The functions are length(), count(), match(), search() and value().',
		);
		expect(error('$[?length (@) > 1]')).toEqual({
			message: 'No space is allowed between a function name and its (.',
			position: 9,
		});
		expect(error('$[?price > 1]').message).toBe(
			"Unknown name “price”. For a member of the current item write @.price; text needs quotes, like 'price'.",
		);
		expect(error('$[?@ == True]').message).toBe('Write true in lower case.');
		expect(error('$[?true]').message).toContain("A literal on its own isn't a test");
		expect(error('$[?!@.a == 1]').message).toContain('To negate a comparison, write !(… == …).');
		expect(error('$["\\q"]').message).toBe(
			'Invalid escape \\q. Use \\b \\f \\n \\r \\t \\/ \\\\ \\" or \\uXXXX.',
		);
		expect(error('$. a').message).toBe('No space is allowed after “.”.');
		expect(error('$..').message).toBe('The query ends after “..”. Add a name, * or [ ].');
		expect(error('$ ').message).toBe('Remove the space at the end of the query.');
	});
});

describe('slices and comparisons', () => {
	it('computes slice indexes per RFC 9535', () => {
		expect(sliceIndexes(10, 1, 3)).toEqual([1, 2]);
		expect(sliceIndexes(10, undefined, undefined, -3)).toEqual([9, 6, 3, 0]);
		expect(sliceIndexes(0, undefined, undefined, -1)).toEqual([]);
		expect(sliceIndexes(5, -100, 100)).toEqual([0, 1, 2, 3, 4]);
		expect(sliceIndexes(5, 100, -100, -1)).toEqual([4, 3, 2, 1, 0]);
		expect(sliceIndexes(5, 1, 3, 0)).toEqual([]);
	});

	it('compares strings by code point, not UTF-16 unit', () => {
		expect('😀' < '\uE000').toBe(true); // what JavaScript says
		expect(compareCodePoints('😀', '\uE000')).toBeGreaterThan(0);
		expect(compareCodePoints('a', 'b')).toBeLessThan(0);
		expect(compareCodePoints('ab', 'a')).toBeGreaterThan(0);
		expect(compareCodePoints('😀', '😁')).toBeLessThan(0);
		expect(compareCodePoints('x', 'x')).toBe(0);
	});
});

describe('I-Regexp', () => {
	it('maps valid patterns to JavaScript', () => {
		expect(translateIRegexp('a.c')).toBe('a[^\\n\\r]c');
		expect(translateIRegexp('[a-z]+\\.[^.]{2,3}')).toBe('[a-z]+\\.[^.]{2,3}');
		expect(translateIRegexp('\\p{Lu}\\P{Nd}')).toBe('\\p{Lu}\\P{Nd}');
		expect(translateIRegexp('a\\-b[\\-x-]')).toBe('a-b[\\-x\\-]');
		expect(translateIRegexp('(ab|cd)?')).toBe('(?:ab|cd)?');
		expect(translateIRegexp('')).toBe('');
	});

	it('rejects what I-Regexp leaves out', () => {
		for (const pattern of [
			'\\d',
			'\\w',
			'\\s',
			'\\b',
			'a*?',
			'a{,2}',
			'(?:a)',
			'(?=a)',
			'\\1',
			'[]',
			'[a-c-e]',
			'\\p{IsBasicLatin}',
			'a{3,2}',
			')',
			'[\\p{L}-z]',
		]) {
			expect(translateIRegexp(pattern), pattern).toBeUndefined();
		}
	});
});

describe('output', () => {
	const matches = queryJson('$..b', { a: { b: 1 }, b: [true] });

	it('formats values, paths or both', () => {
		expect(formatMatches(matches, 'values', 0)).toBe('[[true],1]');
		expect(formatMatches(matches, 'paths', 0)).toBe(`["$['b']","$['a']['b']"]`);
		expect(formatMatches(matches, 'both', 0)).toBe(
			`[{"path":"$['b']","value":[true]},{"path":"$['a']['b']","value":1}]`,
		);
		expect(formatMatches([], 'values')).toBe('[]');
	});

	it('stops runaway queries', () => {
		let chain: JsonValue = 0;
		for (let i = 0; i < 1000; i++) chain = [chain];
		expect(() => queryJson('$..*..*..*', chain)).toThrow(
			`more than ${MAX_NODES.toLocaleString('en-GB')} nodes`,
		);
	});

	it('handles deeply nested documents without recursion limits', () => {
		let deep: JsonValue = 'bottom';
		for (let i = 0; i < 20000; i++) deep = { a: deep };
		const found = queryJson("$..[?@ == 'bottom']", deep);
		expect(found).toHaveLength(1);
		expect(found[0]!.path).toBe(`$${"['a']".repeat(20000)}`);
		expect(queryJson('$..a', deep)).toHaveLength(20000);
	});
});
