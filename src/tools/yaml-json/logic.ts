import { parseAllDocuments, stringify } from 'yaml';

export type Direction = 'yaml-json' | 'json-yaml';

export const SAMPLES: Record<Direction, string> = {
	'yaml-json': `# Comments are dropped: JSON has none
name: tooli
version: 2.1
private: true
tags: [fast, local]
build:
  command: npm run build
  env:
    NODE_ENV: production
notes: |
  Multi-line strings
  keep their line breaks.
`,
	'json-yaml': `{
  "name": "tooli",
  "version": 2.1,
  "private": true,
  "tags": ["fast", "local"],
  "build": {
    "command": "npm run build",
    "env": { "NODE_ENV": "production" }
  },
  "notes": "Multi-line strings\\nkeep their line breaks.\\n"
}`,
};

function clampIndent(indent: number): number {
	return Math.min(Math.max(Math.trunc(indent) || 2, 1), 8);
}

/**
 * Convert YAML to JSON. A stream of several `---` documents becomes a JSON
 * array with one entry per document.
 */
export function yamlToJson(yaml: string, indent = 2): string {
	if (yaml.trim() === '') return '';
	const docs = parseAllDocuments(yaml);
	const values: unknown[] = [];
	for (const doc of docs) {
		const problem = doc.errors[0];
		if (problem) throw new Error(`Invalid YAML: ${problem.message}`);
		values.push(doc.toJS());
	}
	if (values.length === 0) return '';
	const value = values.length === 1 ? values[0] : values;
	const json = JSON.stringify(value, null, clampIndent(indent));
	if (json === undefined) throw new Error('This YAML has no value that JSON can represent.');
	return json;
}

/** Convert JSON to YAML. */
export function jsonToYaml(json: string, indent = 2): string {
	if (json.trim() === '') return '';
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch (err) {
		throw new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
	}
	return stringify(value, { indent: clampIndent(indent), lineWidth: 0 });
}

export function convert(input: string, direction: Direction, indent = 2): string {
	return direction === 'yaml-json' ? yamlToJson(input, indent) : jsonToYaml(input, indent);
}
