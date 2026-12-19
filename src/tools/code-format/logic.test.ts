import { describe, expect, it } from 'vitest';
import { detectLanguage, formatCode, minifyHtml } from './logic';

describe('detectLanguage', () => {
	it('tells HTML, CSS and JS apart', () => {
		expect(detectLanguage('<!DOCTYPE html><html></html>')).toBe('html');
		expect(detectLanguage('  <div class="a">x</div>')).toBe('html');
		expect(detectLanguage('body{margin:0}')).toBe('css');
		expect(detectLanguage('.btn:hover { color: red; }')).toBe('css');
		expect(detectLanguage('@media (max-width: 600px) { a { b: c } }')).toBe('css');
		expect(detectLanguage('function a(){return 1}')).toBe('js');
		expect(detectLanguage('const x = { a: 1 };')).toBe('js');
		expect(detectLanguage('if (a) { b: 1 }')).toBe('js');
	});
});

describe('minifyHtml', () => {
	it('collapses whitespace and drops comments', () => {
		expect(minifyHtml('<ul>\n  <li> One </li>\n  <!-- note -->\n  <li>Two</li>\n</ul>\n')).toBe(
			'<ul><li> One </li><li>Two</li></ul>',
		);
	});
	it('keeps conditional comments and preformatted content', () => {
		const html = '<!--[if IE]><p>IE</p><![endif]-->\n<pre>  a\n    b</pre>\n<textarea>\n x </textarea>';
		expect(minifyHtml(html)).toBe(
			'<!--[if IE]><p>IE</p><![endif]--><pre>  a\n    b</pre><textarea>\n x </textarea>',
		);
	});
	it('keeps one space between inline elements', () => {
		expect(minifyHtml('<p>\n  <b>bold</b>\n  <i>italic</i>\n</p>')).toBe('<p><b>bold</b> <i>italic</i></p>');
	});
	it('tidies attribute whitespace', () => {
		expect(minifyHtml('<a   href = "x"\n   class="y"  >link</a>')).toBe('<a href="x" class="y">link</a>');
	});
	it('runs inline minifiers on style and JavaScript only', () => {
		const html =
			'<style> a { color : red } </style><script type="text/template"> {{ x }} </script><script> let a = 1 </script>';
		expect(minifyHtml(html, { css: () => 'CSS', js: () => 'JS' })).toBe(
			'<style>CSS</style><script type="text/template"> {{ x }} </script><script>JS</script>',
		);
	});
});

describe('formatCode', () => {
	it('beautifies JavaScript with spaces or tabs', async () => {
		const result = await formatCode('function a(b){if(b){return 1}}', 'js', 'beautify', { indent: 2 });
		expect(result.output).toBe('function a(b) {\n  if (b) {\n    return 1\n  }\n}');
		const tabs = await formatCode('if(a){b()}', 'js', 'beautify', { indent: 0 });
		expect(tabs.output).toBe('if (a) {\n\tb()\n}');
	});
	it('beautifies CSS and HTML', async () => {
		expect((await formatCode('a{color:red;margin:0}', 'css', 'beautify', { indent: 2 })).output).toBe(
			'a {\n  color: red;\n  margin: 0\n}',
		);
		expect((await formatCode('<div><p>Hi</p></div>', 'html', 'beautify', { indent: 2 })).output).toBe(
			'<div>\n  <p>Hi</p>\n</div>',
		);
	});
	it('minifies JavaScript and CSS and counts bytes', async () => {
		const js = await formatCode(
			'function add(first, second) {\n  return first + second;\n}\nconsole.log(add(1, 2));',
			'js',
			'minify',
			{ indent: 2 },
		);
		expect(js.output.length).toBeLessThan(60);
		expect(js.outputBytes).toBeLessThan(js.inputBytes);
		const css = await formatCode('a {\n  color: #ff0000;\n  margin: 0px;\n}\n/* x */', 'css', 'minify', {
			indent: 2,
		});
		expect(css.output).toBe('a{color red;margin:0}'.replace(' ', ':'));
	});
	it('minifies HTML with its inline CSS and JavaScript', async () => {
		const html =
			'<html>\n <style>\n  p { color: #ffffff; }\n </style>\n <p>Hi</p>\n <script>\n  const greeting = "hi";\n  console.log(greeting);\n </script>\n</html>';
		const { output } = await formatCode(html, 'html', 'minify', { indent: 2 });
		expect(output).toMatch(
			/^<html><style>p\{color:#fff\}<\/style><p>Hi<\/p><script>[^\n]*console\.log\("hi"\)[^\n]*<\/script><\/html>$/,
		);
	});
	it('reports JavaScript syntax errors with a location', async () => {
		await expect(formatCode('let = ;', 'js', 'minify', { indent: 2 })).rejects.toThrow(/line 1, column/);
	});
});
