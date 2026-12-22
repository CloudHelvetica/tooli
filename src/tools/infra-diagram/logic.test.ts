import { describe, expect, it } from 'vitest';
import {
	analyze,
	escapeLabel,
	EXAMPLES,
	findingsReport,
	findingsSummary,
	imageIsFloating,
	parsePort,
	toMermaid,
	type Analysis,
} from './logic';

const run = (text: string, name = 'input.yaml') => analyze([{ name, text }]);
const texts = (analysis: Analysis, level?: string) =>
	analysis.findings.filter((f) => !level || f.level === level).map((f) => `${f.where}: ${f.text}`);
const edges = (analysis: Analysis) => {
	const label = new Map(analysis.graph.nodes.map((n) => [n.id, n.label[0]!]));
	return analysis.graph.edges.map(
		(e) => `${label.get(e.from)} -> ${label.get(e.to)}${e.label ? ` [${e.label}]` : ''}`,
	);
};

describe('helpers', () => {
	it('spots images that float', () => {
		expect(imageIsFloating('nginx')).toBe(true);
		expect(imageIsFloating('nginx:latest')).toBe(true);
		expect(imageIsFloating('localhost:5000/app')).toBe(true);
		expect(imageIsFloating('nginx:1.27')).toBe(false);
		expect(imageIsFloating('nginx@sha256:abc')).toBe(false);
		expect(imageIsFloating('${IMAGE}')).toBe(false);
	});
	it('parses compose ports', () => {
		expect(parsePort('8080:80')).toEqual({ host: '', published: '8080', target: '80' });
		expect(parsePort('127.0.0.1:5432:5432/tcp')).toEqual({
			host: '127.0.0.1',
			published: '5432',
			target: '5432',
		});
		expect(parsePort('3000')).toEqual({ host: '', published: '', target: '3000' });
		expect(parsePort({ published: 443, target: 8443 })).toEqual({
			host: '',
			published: '443',
			target: '8443',
		});
	});
	it('escapes Mermaid syntax in labels', () => {
		expect(escapeLabel('a "b" <c> #1 `x`')).toBe('a #quot;b#quot; #lt;c#gt; #35;1 #96;x#96;');
	});
});

describe('docker-compose', () => {
	const result = run(EXAMPLES.compose.text);
	it('draws services, volumes and published ports', () => {
		expect(result.kind).toBe('compose');
		expect(result.summary).toBe('6 services, 2 volumes');
		expect(edges(result)).toEqual(
			expect.arrayContaining([
				'Your machine -> proxy [80]',
				'proxy -> web [needs]',
				'api -> db [needs healthy]',
				'proxy -> caddy-data',
				'Your machine -> db [5432]',
			]),
		);
	});
	it('finds the mistakes planted in the example', () => {
		const all = texts(result).join('\n');
		expect(texts(result, 'problem')).toEqual([
			expect.stringContaining('api: Waits for “db” to be healthy, but “db” has no healthcheck'),
			'worker: Depends on “queue”, which isn’t a service in this file.',
		]);
		expect(all).toContain('db: The image “postgres” isn’t pinned');
		expect(all).toContain('api: The value of JWT_SECRET is written in the file');
		expect(all).toContain('db: Port 5432 of this data store is open to every network');
		expect(all).toContain('worker: Has no restart policy');
	});
	it('flags clashes, undeclared volumes and risky mounts', () => {
		const other = run(`version: "3.8"
services:
  a:
    image: nginx:1.27
    privileged: true
    ports: ["8080:80"]
    volumes: ["/var/run/docker.sock:/var/run/docker.sock", "data:/data", "./src:/app"]
    networks: [front, back]
  b:
    image: nginx:1.27
    ports: ["8080:80"]
    networks: [back]
networks:
  front:
`);
		const all = texts(other).join('\n');
		expect(all).toContain('b: Publishes port 8080, which “a” already uses');
		expect(all).toContain('a: Uses the volume “data”, which isn’t declared');
		expect(all).toContain('a: Mounts the Docker socket');
		expect(all).toContain('a: Runs privileged');
		expect(all).toContain('a: Joins the network “back”, which isn’t declared');
		expect(all).toContain('“version” line is obsolete');
		expect(edges(other)).toContain('a -> front');
		expect(other.graph.nodes.some((n) => n.label[0] === './src')).toBe(false);
	});
});

describe('Kubernetes', () => {
	const result = run(EXAMPLES.kubernetes.text);
	it('connects ingress, services, workloads and what they use', () => {
		expect(result.kind).toBe('kubernetes');
		expect(result.summary).toMatch(/^8 resources: 2 Service, 2 Deployment/);
		expect(edges(result)).toEqual(
			expect.arrayContaining([
				'Outside the cluster -> Ingress: shop [shop.example.com]',
				'Ingress: shop -> Service: web [shop.example.com/]',
				'Service: web -> Deployment: web [80 → 8080]',
				'Deployment: api -> ConfigMap: api-config [config]',
				'Deployment: api -> Secret: db-credentials [secret]',
				'Deployment: api -> PersistentVolumeClaim: uploads [storage]',
				'HorizontalPodAutoscaler: web -> Deployment: web [scales 3 to 10]',
			]),
		);
	});
	it('finds the broken selector and the missing limits', () => {
		expect(texts(result, 'problem')).toEqual([
			expect.stringContaining('Service api: Its selector (app=shop-api) matches none'),
		]);
		const all = texts(result).join('\n');
		expect(all).toContain('Deployment api: The image “ghcr.io/example/shop-api:latest” isn’t pinned');
		expect(all).toContain('Deployment api: No memory limit on api');
		expect(all).toContain('Deployment api: Uses the Secret “db-credentials”, which isn’t in these files');
		expect(all).not.toContain('Deployment web: No');
	});
	it('reads lists, several files and namespaces, and flags secrets in the file', () => {
		const many = analyze([
			{
				name: 'a.yaml',
				text: 'apiVersion: v1\nkind: List\nitems:\n  - apiVersion: v1\n    kind: Secret\n    metadata: { name: s, namespace: one }\n    data: { key: dmFsdWU= }',
			},
			{
				name: 'b.yaml',
				text: 'apiVersion: v1\nkind: Pod\nmetadata: { name: p, namespace: two }\nspec:\n  hostNetwork: true\n  containers:\n    - { name: c, image: "busybox:1.36" }',
			},
		]);
		expect(many.summary).toBe('2 resources in 2 namespaces: 1 Secret, 1 Pod');
		expect(many.graph.nodes.map((n) => n.group)).toEqual(['namespace: one', 'namespace: two']);
		expect(texts(many).join('\n')).toContain('Secret s: The secret’s values are in this file');
		expect(texts(many).join('\n')).toContain('Pod p: Sets hostNetwork');
	});
	it('explains Helm templates instead of failing on them', () => {
		expect(() => run('apiVersion: v1\nkind: Service\nmetadata:\n  name: {{ .Release.Name }}')).toThrow(
			/Helm/,
		);
	});
});

describe('GitHub Actions', () => {
	const result = run(EXAMPLES.actions.text, 'ci.yml');
	it('draws jobs in the order they run', () => {
		expect(result.kind).toBe('actions');
		expect(result.summary).toBe('1 workflow, 4 jobs');
		expect(edges(result)).toEqual([
			'on: push, pull_request -> lint',
			'on: push, pull_request -> test',
			'lint -> build',
			'test -> build',
			'build -> deploy [if]',
		]);
		expect(result.graph.nodes.find((n) => n.label[0] === 'test')!.label).toContain('matrix ×4');
		expect(result.graph.nodes.find((n) => n.label[0] === 'deploy')!.label).toContain(
			'environment: production',
		);
	});
	it('finds script injection, floating actions and missing permissions', () => {
		const all = texts(result).join('\n');
		expect(all).toContain(
			'build: In step “Say what is being built”, ${{ github.event.pull_request.title }} is pasted into a shell script',
		);
		expect(all).toContain('build: Uses “some-org/upload-site@main”');
		expect(all).toContain('1 third-party action is pinned to a tag');
		expect(all).toContain('CI: Sets no “permissions”');
		expect(all).toContain('lint, test, deploy: Have no “timeout-minutes”');
	});
	it('catches unknown and circular needs, and dangerous triggers', () => {
		const bad = run(`on: pull_request_target
permissions: write-all
jobs:
  a:
    needs: [b, ghost]
    runs-on: ubuntu-20.04
    steps:
      - uses: actions/checkout@v4
        with: { ref: "\${{ github.event.pull_request.head.sha }}" }
      - run: echo "::set-output name=x::1"
  b:
    needs: a
    runs-on: ubuntu-latest
    steps: []
`);
		const all = texts(bad).join('\n');
		expect(all).toContain('a: Needs the job “ghost”');
		expect(all).toContain('a → b → a need each other in a circle');
		expect(all).toContain('checks out the pull request’s own code');
		expect(all).toContain('write access to everything');
		expect(all).toContain('“ubuntu-20.04”, a runner image GitHub has retired');
		expect(all).toContain('::set-output');
	});
	it('groups several workflows', () => {
		const two = analyze([
			{ name: 'a.yml', text: 'name: A\non: push\njobs:\n  x: { runs-on: ubuntu-latest, steps: [] }' },
			{ name: 'b.yml', text: 'on: [push]\njobs:\n  x: { runs-on: ubuntu-latest, steps: [] }' },
		]);
		expect(two.summary).toBe('2 workflows, 2 jobs');
		expect(new Set(two.graph.nodes.map((n) => n.group))).toEqual(new Set(['A', 'b.yml']));
	});
});

describe('analyze', () => {
	it('explains input it cannot use', () => {
		expect(() => run('')).toThrow(/Nothing/);
		expect(() => run('name: test')).toThrow(/Couldn’t tell/);
		expect(() => run('a: [1')).toThrow(/valid YAML/);
	});
});

describe('output', () => {
	const result = run(EXAMPLES.compose.text);
	it('writes a Mermaid flowchart', () => {
		const mermaid = toMermaid(result.graph);
		expect(mermaid.split('\n')[0]).toBe('flowchart LR');
		expect(mermaid).toContain('["proxy<br/>caddy:2.8"]');
		expect(mermaid).toContain('[("db-data<br/>volume")]');
		expect(mermaid).toMatch(/n\d+ -->\|"needs healthy"\| n\d+/);
		expect(mermaid).toMatch(/n\d+ -\.-> n\d+/);
	});
	it('draws namespaces as boxes', () => {
		const mermaid = toMermaid({
			direction: 'LR',
			nodes: [{ id: 'a', label: ['a'], shape: 'box', group: 'namespace: x' }],
			edges: [],
		});
		expect(mermaid).toBe('flowchart LR\n\tsubgraph g0["namespace: x"]\n\t\tn0["a"]\n\tend');
	});
	it('summarises and reports findings', () => {
		expect(findingsSummary(result.findings)).toMatch(/^2 problems, \d+ warnings, \d+ notes?$/);
		expect(findingsSummary([])).toBe('Nothing to flag.');
		expect(findingsReport(result)).toContain('- **Problem** (worker): Depends on “queue”');
	});
});
