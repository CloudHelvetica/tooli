/**
 * Reads docker-compose files, Kubernetes manifests and GitHub Actions workflows, works out how
 * their parts connect, and checks them for common mistakes. The result is a graph (drawn with
 * Mermaid) and a list of findings. Pure.
 */
import { parseAllDocuments } from 'yaml';

type Json = Record<string, any>;

export type Kind = 'compose' | 'kubernetes' | 'actions';
export type Level = 'problem' | 'warning' | 'note';

export interface Finding {
	level: Level;
	/** The service, resource or job it is about. */
	where: string;
	text: string;
}

export type Shape = 'box' | 'round' | 'store' | 'hex' | 'pill';

export interface GraphNode {
	id: string;
	/** Lines of text; the first is the name. */
	label: string[];
	shape: Shape;
	group?: string;
}

export interface Edge {
	from: string;
	to: string;
	label?: string;
	dashed?: boolean;
}

export interface Graph {
	direction: 'LR' | 'TB';
	nodes: GraphNode[];
	edges: Edge[];
}

export interface Analysis {
	kind: Kind;
	/** "docker-compose", "Kubernetes", "GitHub Actions". */
	kindName: string;
	summary: string;
	graph: Graph;
	findings: Finding[];
}

export interface Source {
	name: string;
	text: string;
}

const isObject = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const list = <T = any>(value: unknown): T[] =>
	Array.isArray(value) ? value : value === undefined || value === null ? [] : [value as T];
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const SECRET_NAME = /pass(word|wd)?|secret|token|api_?key|private_?key|credential/i;

class Builder {
	readonly nodes: GraphNode[] = [];
	readonly edges: Edge[] = [];
	readonly findings: Finding[] = [];
	node(id: string, label: string[], shape: Shape = 'box', group?: string): string {
		if (!this.nodes.some((node) => node.id === id)) this.nodes.push({ id, label, shape, group });
		return id;
	}
	edge(from: string, to: string, label?: string, dashed?: boolean): void {
		if (!this.edges.some((e) => e.from === from && e.to === to && e.label === label))
			this.edges.push({ from, to, label, dashed });
	}
	find(level: Level, where: string, text: string): void {
		this.findings.push({ level, where, text });
	}
}

/** "nginx", "nginx:latest" and "repo/app" float with every pull; a tag or digest pins them. */
export function imageIsFloating(image: string): boolean {
	if (!image || image.includes('${') || image.includes('{{')) return false;
	if (image.includes('@sha256:')) return false;
	const tag = /:([^/:]+)$/.exec(image)?.[1];
	return !tag || tag === 'latest';
}

// ---- docker-compose -----------------------------------------------------------------------

export interface Port {
	host: string;
	published: string;
	target: string;
}

/** "8080:80", "127.0.0.1:8080:80/tcp", "80" or the long form with published and target. */
export function parsePort(port: unknown): Port {
	if (isObject(port))
		return {
			host: String(port.host_ip ?? ''),
			published: String(port.published ?? ''),
			target: String(port.target ?? ''),
		};
	const text = String(port).replace(/\/(tcp|udp)$/i, '');
	// An IPv6 host is written in brackets and has colons of its own.
	const bracket = /^(\[[^\]]+\]):(.*)$/.exec(text);
	const parts = (bracket ? bracket[2]! : text).split(':');
	const target = parts.pop() ?? '';
	const published = parts.pop() ?? '';
	return { host: bracket?.[1] ?? parts.pop() ?? '', published, target };
}

const DATABASES =
	/(^|\/)(postgres|postgis|mysql|mariadb|mongo|redis|valkey|memcached|elasticsearch|opensearch|couchdb|cassandra|clickhouse|influxdb|rabbitmq)(:|$)/i;

function environment(value: unknown): [string, string][] {
	if (isObject(value))
		return Object.entries(value).map(([key, v]) => [key, v === null || v === undefined ? '' : String(v)]);
	return list<string>(value).map((item) => {
		const text = String(item);
		const at = text.indexOf('=');
		return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
	});
}

function compose(doc: Json, b: Builder): string {
	const services: Json = isObject(doc.services) ? doc.services : {};
	const names = Object.keys(services);
	const volumes = isObject(doc.volumes) ? Object.keys(doc.volumes) : [];
	const networks = isObject(doc.networks) ? Object.keys(doc.networks) : [];
	const usedNetworks = new Set<string>();
	const hostPorts = new Map<string, string>();
	const noRestart: string[] = [];
	if (doc.version !== undefined)
		b.find(
			'note',
			'file',
			'The top-level “version” line is obsolete; Docker Compose ignores it and it can be removed.',
		);

	for (const name of names) {
		const service: Json = isObject(services[name]) ? services[name] : {};
		const image = typeof service.image === 'string' ? service.image : '';
		const build = service.build
			? `build: ${isObject(service.build) ? (service.build.context ?? '.') : service.build}`
			: '';
		const id = b.node(`svc:${name}`, [name, image || build || 'no image'], 'box');

		if (!image && !build)
			b.find('problem', name, 'Has neither “image” nor “build”, so there is nothing to run.');
		if (image && imageIsFloating(image))
			b.find(
				'warning',
				name,
				`The image “${image}” isn’t pinned to a version, so a later pull can bring in a different one.`,
			);
		if (service.privileged === true)
			b.find('warning', name, 'Runs privileged, which gives the container almost full control of the host.');
		if (service.network_mode === 'host')
			b.find(
				'note',
				name,
				'Uses the host’s network directly, so it isn’t isolated from other services on the machine.',
			);
		if (!service.restart && !service.deploy?.restart_policy) noRestart.push(name);

		const depends = isObject(service.depends_on)
			? Object.entries(service.depends_on)
			: list<string>(service.depends_on).map((n) => [n, {}] as [string, Json]);
		for (const [target, options] of depends) {
			if (!names.includes(target)) {
				b.find('problem', name, `Depends on “${target}”, which isn’t a service in this file.`);
				continue;
			}
			const condition = isObject(options) ? String(options.condition ?? '') : '';
			const healthy = condition === 'service_healthy';
			if (healthy && !services[target]?.healthcheck) {
				b.find(
					'problem',
					name,
					`Waits for “${target}” to be healthy, but “${target}” has no healthcheck, so it would wait forever or fail.`,
				);
			} else if (!condition && DATABASES.test(String(services[target]?.image ?? ''))) {
				b.find(
					'note',
					name,
					`Starts after “${target}” starts, not after it is ready. Add a healthcheck to “${target}” and “condition: service_healthy” here.`,
				);
			}
			b.edge(id, `svc:${target}`, healthy ? 'needs healthy' : 'needs');
		}
		for (const link of list<string>(service.links)) {
			const target = String(link).split(':')[0]!;
			if (names.includes(target)) b.edge(id, `svc:${target}`, 'link');
			else b.find('problem', name, `Links to “${target}”, which isn’t a service in this file.`);
		}
		const shared = /^(service|container):(.+)$/.exec(String(service.network_mode ?? ''));
		if (shared && names.includes(shared[2]!)) b.edge(id, `svc:${shared[2]}`, 'shares network');

		for (const raw of list(service.ports)) {
			const port = parsePort(raw);
			if (!port.published) continue;
			b.node('host', ['Your machine', 'published ports'], 'pill');
			b.edge(
				'host',
				id,
				port.published === port.target ? port.published : `${port.published} → ${port.target}`,
			);
			const key = `${port.host}:${port.published}`;
			if (hostPorts.has(key) && hostPorts.get(key) !== name) {
				b.find(
					'problem',
					name,
					`Publishes port ${port.published}, which “${hostPorts.get(key)}” already uses. Only one of them can start.`,
				);
			}
			hostPorts.set(key, name);
			if (DATABASES.test(image) && !/^(127\.|\[::1\]|localhost)/.test(port.host)) {
				b.find(
					'warning',
					name,
					`Port ${port.published} of this data store is open to every network the machine is on. Write “127.0.0.1:${port.published}:${port.target}” to keep it local, or drop the port if only other services use it.`,
				);
			}
		}

		for (const raw of list(service.volumes)) {
			const source = isObject(raw)
				? String(raw.source ?? '')
				: String(raw).split(':').length > 1
					? String(raw).split(':')[0]!
					: '';
			const type = isObject(raw) ? String(raw.type ?? '') : '';
			if (/docker\.sock$/.test(source))
				b.find(
					'warning',
					name,
					'Mounts the Docker socket, which lets the container control Docker on the host (and so the host itself).',
				);
			if (!source || type === 'bind' || type === 'tmpfs' || /^[./~$]|^[a-zA-Z]:[\\/]/.test(source)) continue;
			if (!volumes.includes(source))
				b.find(
					'problem',
					name,
					`Uses the volume “${source}”, which isn’t declared under the top-level “volumes”.`,
				);
			b.node(`vol:${source}`, [source, 'volume'], 'store');
			b.edge(id, `vol:${source}`, undefined, true);
		}

		for (const network of isObject(service.networks)
			? Object.keys(service.networks)
			: list<string>(service.networks)) {
			usedNetworks.add(network);
			if (!networks.includes(network))
				b.find(
					'problem',
					name,
					`Joins the network “${network}”, which isn’t declared under the top-level “networks”.`,
				);
		}

		for (const [key, value] of environment(service.environment)) {
			if (SECRET_NAME.test(key) && value && !value.includes('${')) {
				b.find(
					'warning',
					name,
					`The value of ${key} is written in the file. Read it from an env file or a secret so it stays out of version control.`,
				);
			}
		}
	}

	// With one network (or none) every service can reach every other; drawing it adds nothing.
	if (usedNetworks.size > 1) {
		for (const name of names) {
			const service: Json = isObject(services[name]) ? services[name] : {};
			for (const network of isObject(service.networks)
				? Object.keys(service.networks)
				: list<string>(service.networks)) {
				b.node(`net:${network}`, [network, 'network'], 'hex');
				b.edge(`svc:${name}`, `net:${network}`, undefined, true);
			}
		}
	}
	if (noRestart.length) {
		b.find(
			'note',
			noRestart.join(', '),
			`${noRestart.length === 1 ? 'Has' : 'Have'} no restart policy, so ${noRestart.length === 1 ? 'it stays' : 'they stay'} down after a crash or a reboot. Add “restart: unless-stopped” if that isn’t intended.`,
		);
	}
	return [
		plural(names.length, 'service'),
		volumes.length ? plural(volumes.length, 'volume') : '',
		networks.length ? plural(networks.length, 'network') : '',
	]
		.filter(Boolean)
		.join(', ');
}

// ---- Kubernetes ---------------------------------------------------------------------------

const WORKLOADS = ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob', 'Pod'];
const DRAWN = [
	...WORKLOADS,
	'Service',
	'Ingress',
	'ConfigMap',
	'Secret',
	'PersistentVolumeClaim',
	'HorizontalPodAutoscaler',
];

function podTemplate(resource: Json): { spec: Json; labels: Json } | undefined {
	const template =
		resource.kind === 'Pod'
			? resource
			: resource.kind === 'CronJob'
				? resource.spec?.jobTemplate?.spec?.template
				: resource.spec?.template;
	if (!isObject(template) || !isObject(template.spec)) return undefined;
	return { spec: template.spec, labels: isObject(template.metadata?.labels) ? template.metadata.labels : {} };
}

function kubernetes(resources: Json[], b: Builder): string {
	const namespaces = new Set(resources.map((r) => String(r.metadata?.namespace ?? 'default')));
	const group = (ns: string) => (namespaces.size > 1 ? `namespace: ${ns}` : undefined);
	const key = (kind: string, ns: string, name: string) => `${kind}/${ns}/${name}`;
	const have = new Map<string, Json>();
	const counts = new Map<string, number>();

	for (const resource of resources) {
		const kind = String(resource.kind);
		const ns = String(resource.metadata?.namespace ?? 'default');
		const name = String(resource.metadata?.name ?? resource.metadata?.generateName ?? '(unnamed)');
		counts.set(kind, (counts.get(kind) ?? 0) + 1);
		const id = key(kind, ns, name);
		if (have.has(id))
			b.find(
				'problem',
				`${kind} ${name}`,
				'Is defined more than once; the later copy would overwrite the earlier one.',
			);
		have.set(id, resource);
		if (!DRAWN.includes(kind)) continue;
		const replicas = resource.spec?.replicas;
		const detail = WORKLOADS.includes(kind)
			? [
					...list(podTemplate(resource)?.spec.containers).map((c: Json) => String(c.image ?? '')),
					typeof replicas === 'number' && replicas !== 1 ? `×${replicas}` : '',
				].filter(Boolean)
			: kind === 'Service' && resource.spec?.type && resource.spec.type !== 'ClusterIP'
				? [String(resource.spec.type)]
				: [];
		const shape: Shape =
			kind === 'Service'
				? 'round'
				: kind === 'Ingress'
					? 'hex'
					: WORKLOADS.includes(kind)
						? 'box'
						: kind === 'HorizontalPodAutoscaler'
							? 'pill'
							: 'store';
		b.node(id, [`${kind}: ${name}`, ...detail.slice(0, 3)], shape, group(ns));
	}

	/** A reference to something that may live outside these files: drawn either way. */
	const refer = (from: string, kind: string, ns: string, name: string, label: string, owner: string) => {
		const id = key(kind, ns, name);
		if (!have.has(id)) {
			b.node(id, [`${kind}: ${name}`, 'not in these files'], 'store', group(ns));
			b.find(
				'note',
				owner,
				`Uses the ${kind} “${name}”, which isn’t in these files. It must already exist in the cluster.`,
			);
		}
		b.edge(from, id, label, true);
	};

	for (const resource of resources) {
		const kind = String(resource.kind);
		const ns = String(resource.metadata?.namespace ?? 'default');
		const name = String(resource.metadata?.name ?? '(unnamed)');
		const id = key(kind, ns, name);
		const where = `${kind} ${name}`;
		const spec: Json = isObject(resource.spec) ? resource.spec : {};

		if (WORKLOADS.includes(kind)) {
			const pod = podTemplate(resource);
			if (!pod) continue;
			const containers: Json[] = list(pod.spec.containers).filter(isObject);
			const all: Json[] = [...containers, ...list(pod.spec.initContainers).filter(isObject)];
			const longRunning = ['Deployment', 'StatefulSet', 'DaemonSet'].includes(kind);

			for (const container of all) {
				const image = String(container.image ?? '');
				if (imageIsFloating(image))
					b.find(
						'warning',
						where,
						`The image “${image}” isn’t pinned to a version, so pods can end up running different code.`,
					);
				if (container.securityContext?.privileged === true)
					b.find(
						'warning',
						where,
						`Container “${container.name}” runs privileged, with almost full control of the node.`,
					);
				for (const env of list<Json>(container.env).filter(isObject)) {
					if (SECRET_NAME.test(String(env.name)) && typeof env.value === 'string' && env.value) {
						b.find(
							'warning',
							where,
							`The value of ${env.name} is written in the manifest. Put it in a Secret and refer to it with secretKeyRef.`,
						);
					}
					const from = env.valueFrom;
					if (from?.configMapKeyRef?.name)
						refer(id, 'ConfigMap', ns, String(from.configMapKeyRef.name), 'config', where);
					if (from?.secretKeyRef?.name)
						refer(id, 'Secret', ns, String(from.secretKeyRef.name), 'secret', where);
				}
				for (const from of list<Json>(container.envFrom).filter(isObject)) {
					if (from.configMapRef?.name)
						refer(id, 'ConfigMap', ns, String(from.configMapRef.name), 'config', where);
					if (from.secretRef?.name) refer(id, 'Secret', ns, String(from.secretRef.name), 'secret', where);
				}
			}
			const noLimit = containers.filter((c) => !c.resources?.limits?.memory).map((c) => c.name);
			const noRequest = containers.filter((c) => !c.resources?.requests).map((c) => c.name);
			if (noRequest.length)
				b.find(
					'warning',
					where,
					`No resource requests on ${noRequest.join(', ')}, so the scheduler can’t tell whether a node has room for it.`,
				);
			if (noLimit.length)
				b.find(
					'warning',
					where,
					`No memory limit on ${noLimit.join(', ')}, so a leak can take down other pods on the node.`,
				);
			if (longRunning) {
				const noReady = containers.filter((c) => !c.readinessProbe).map((c) => c.name);
				if (noReady.length)
					b.find(
						'note',
						where,
						`No readiness probe on ${noReady.join(', ')}, so traffic is sent to pods before they can answer.`,
					);
			}
			const rootOk = (c: Json) =>
				c.securityContext?.runAsNonRoot === true ||
				pod.spec.securityContext?.runAsNonRoot === true ||
				Number(c.securityContext?.runAsUser ?? pod.spec.securityContext?.runAsUser) > 0;
			if (containers.some((c) => !rootOk(c)))
				b.find(
					'note',
					where,
					'Nothing stops its containers running as root. Set “runAsNonRoot: true” in the security context if the image allows it.',
				);
			for (const flag of ['hostNetwork', 'hostPID', 'hostIPC']) {
				if (pod.spec[flag] === true)
					b.find('warning', where, `Sets ${flag}, which removes the isolation between the pod and its node.`);
			}
			for (const volume of list<Json>(pod.spec.volumes).filter(isObject)) {
				if (volume.hostPath)
					b.find('warning', where, `Mounts “${volume.hostPath.path}” from the node’s own disk (hostPath).`);
				if (volume.configMap?.name)
					refer(id, 'ConfigMap', ns, String(volume.configMap.name), 'config', where);
				if (volume.secret?.secretName)
					refer(id, 'Secret', ns, String(volume.secret.secretName), 'secret', where);
				if (volume.persistentVolumeClaim?.claimName)
					refer(
						id,
						'PersistentVolumeClaim',
						ns,
						String(volume.persistentVolumeClaim.claimName),
						'storage',
						where,
					);
			}
		} else if (kind === 'Service') {
			const selector = isObject(spec.selector) ? Object.entries(spec.selector) : [];
			const ports = list<Json>(spec.ports)
				.filter(isObject)
				.map((p) =>
					p.targetPort !== undefined && p.targetPort !== p.port
						? `${p.port} → ${p.targetPort}`
						: String(p.port),
				)
				.join(', ');
			if (['LoadBalancer', 'NodePort'].includes(String(spec.type))) {
				b.node('internet', ['Outside the cluster'], 'pill');
				b.edge('internet', id, String(spec.type));
			}
			if (!selector.length) continue;
			let matched = 0;
			let candidates = 0;
			for (const other of resources) {
				if (!WORKLOADS.includes(String(other.kind)) || String(other.metadata?.namespace ?? 'default') !== ns)
					continue;
				candidates++;
				const labels = podTemplate(other)?.labels ?? {};
				if (!selector.every(([label, value]) => String(labels[label]) === String(value))) continue;
				matched++;
				b.edge(id, key(String(other.kind), ns, String(other.metadata?.name)), ports);
			}
			if (!matched && candidates) {
				b.find(
					'problem',
					where,
					`Its selector (${selector.map(([k, v]) => `${k}=${v}`).join(', ')}) matches none of the workloads in these files, so it would send traffic nowhere.`,
				);
			}
		} else if (kind === 'Ingress') {
			b.node('internet', ['Outside the cluster'], 'pill');
			const backends: [string, string][] = [];
			const backendName = (backend: Json | undefined) => backend?.service?.name ?? backend?.serviceName;
			if (backendName(spec.defaultBackend ?? spec.backend))
				backends.push([String(backendName(spec.defaultBackend ?? spec.backend)), 'default']);
			const hosts = new Set<string>();
			for (const rule of list<Json>(spec.rules).filter(isObject)) {
				if (rule.host) hosts.add(String(rule.host));
				for (const path of list<Json>(rule.http?.paths).filter(isObject)) {
					const target = backendName(path.backend);
					if (target) backends.push([String(target), `${rule.host ?? ''}${path.path ?? '/'}`]);
				}
			}
			b.edge('internet', id, [...hosts].slice(0, 2).join(', ') || undefined);
			for (const [target, label] of backends) {
				if (!have.has(key('Service', ns, target)))
					b.find('problem', where, `Routes to the Service “${target}”, which isn’t in these files.`);
				else b.edge(id, key('Service', ns, target), label);
			}
			if (!list(spec.tls).length)
				b.find(
					'note',
					where,
					'Has no TLS section, so it serves plain HTTP unless the ingress controller adds a certificate by default.',
				);
		} else if (kind === 'HorizontalPodAutoscaler') {
			const target = spec.scaleTargetRef;
			if (target?.kind && target?.name) {
				const targetId = key(String(target.kind), ns, String(target.name));
				if (have.has(targetId))
					b.edge(id, targetId, `scales ${spec.minReplicas ?? 1} to ${spec.maxReplicas ?? '?'}`, true);
				else
					b.find('problem', where, `Scales the ${target.kind} “${target.name}”, which isn’t in these files.`);
			}
		} else if (kind === 'Secret') {
			if (
				(isObject(resource.data) && Object.keys(resource.data).length) ||
				(isObject(resource.stringData) && Object.keys(resource.stringData).length)
			) {
				b.find(
					'warning',
					where,
					'The secret’s values are in this file. Base64 is not encryption, so anyone who can read the file can read them.',
				);
			}
		}
	}
	const kinds = [...counts].sort((a, b2) => b2[1] - a[1]).map(([kind, count]) => `${count} ${kind}`);
	return `${plural(resources.length, 'resource')}${namespaces.size > 1 ? ` in ${namespaces.size} namespaces` : ''}: ${kinds.join(', ')}`;
}

// ---- GitHub Actions -----------------------------------------------------------------------

const UNTRUSTED =
	/\$\{\{[^}]*github\.(head_ref|event\.(issue\.(title|body)|pull_request\.(title|body|head\.(ref|label))|comment\.body|review\.body|review_comment\.body|discussion\.(title|body)|head_commit\.(message|author\.(name|email))|pages\.[^}]*page_name))[^}]*\}\}/;
const RETIRED_RUNNERS = /^(ubuntu-(16|18|20)\.04|macos-(10\.15|11|12)|windows-2016|windows-2019)$/;

function matrixSize(strategy: unknown): number {
	const matrix = isObject(strategy) ? strategy.matrix : undefined;
	if (!isObject(matrix)) return 1;
	const axes = Object.entries(matrix).filter(
		([name, values]) => name !== 'include' && name !== 'exclude' && Array.isArray(values),
	);
	if (!axes.length) return list(matrix.include).length || 1;
	return axes.reduce((size, [, values]) => size * (values.length || 1), 1);
}

function actions(workflows: { name: string; doc: Json }[], b: Builder): string {
	let jobCount = 0;
	const many = workflows.length > 1;
	for (const [index, { name: file, doc }] of workflows.entries()) {
		const title = typeof doc.name === 'string' ? doc.name : file;
		const group = many ? title : undefined;
		const id = (job: string) => `w${index}:${job}`;
		const on = doc.on ?? doc.true;
		const triggers =
			typeof on === 'string'
				? [on]
				: Array.isArray(on)
					? on.map(String)
					: isObject(on)
						? Object.keys(on)
						: [];
		const jobs: Json = isObject(doc.jobs) ? doc.jobs : {};
		const names = Object.keys(jobs);
		jobCount += names.length;
		const start = b.node(
			`w${index}:on`,
			[triggers.length ? `on: ${triggers.join(', ')}` : 'no trigger'],
			'pill',
			group,
		);
		if (!triggers.length) b.find('problem', title, 'Has no “on” trigger, so it never runs.');

		if (triggers.includes('pull_request_target')) {
			const checksOutHead = JSON.stringify(jobs).includes('github.event.pull_request.head');
			b.find(
				checksOutHead ? 'warning' : 'note',
				title,
				checksOutHead
					? 'Runs on pull_request_target and checks out the pull request’s own code. That code then runs with this repository’s secrets and a write token; anyone who can open a pull request can take them.'
					: 'Runs on pull_request_target, which has access to secrets even for pull requests from forks. Never check out or run the pull request’s code in it.',
			);
		}
		if (doc.permissions === 'write-all')
			b.find(
				'warning',
				title,
				'Gives the token write access to everything (“permissions: write-all”). List only what the jobs need.',
			);
		else if (doc.permissions === undefined && names.some((job) => jobs[job]?.permissions === undefined)) {
			b.find(
				'note',
				title,
				'Sets no “permissions”, so the token gets the repository’s default access. Start from “permissions: contents: read” and add what each job needs.',
			);
		}

		const unpinned = new Set<string>();
		const noTimeout: string[] = [];
		for (const job of names) {
			const spec: Json = isObject(jobs[job]) ? jobs[job] : {};
			const where = many ? `${title} › ${job}` : job;
			const steps: Json[] = list(spec.steps).filter(isObject);
			const runsOn = isObject(spec['runs-on'])
				? list(spec['runs-on'].labels ?? spec['runs-on'].group).join(', ')
				: list(spec['runs-on']).join(', ');
			const copies = matrixSize(spec.strategy);
			b.node(
				id(job),
				[
					typeof spec.name === 'string' && !spec.name.includes('${{') ? spec.name : job,
					typeof spec.uses === 'string'
						? `calls ${spec.uses}`
						: [runsOn, plural(steps.length, 'step')].filter(Boolean).join(' · '),
					...(copies > 1 ? [`matrix ×${copies}`] : []),
					...(spec.environment
						? [`environment: ${isObject(spec.environment) ? spec.environment.name : spec.environment}`]
						: []),
				],
				'box',
				group,
			);
			const needs = list<string>(spec.needs).map(String);
			if (!needs.length) b.edge(start, id(job));
			for (const needed of needs) {
				if (names.includes(needed)) b.edge(id(needed), id(job), spec.if ? 'if' : undefined);
				else b.find('problem', where, `Needs the job “${needed}”, which doesn’t exist in this workflow.`);
			}

			for (const runner of list<string>(spec['runs-on']).map(String)) {
				if (RETIRED_RUNNERS.test(runner))
					b.find(
						'warning',
						where,
						`Runs on “${runner}”, a runner image GitHub has retired. The job will fail or wait forever.`,
					);
			}
			if (spec['timeout-minutes'] === undefined && !spec.uses) noTimeout.push(job);
			for (const use of [spec.uses, ...steps.map((step) => step.uses)]) {
				if (typeof use !== 'string' || use.startsWith('./') || use.startsWith('docker://')) continue;
				const [action = '', ref = ''] = use.split('@');
				if (/^(main|master|develop|dev|HEAD)$/.test(ref)) {
					b.find(
						'warning',
						where,
						`Uses “${use}”, a branch that changes whenever its owner pushes. Pin a release tag or a commit.`,
					);
				} else if (!/^[0-9a-f]{40}$/.test(ref) && !/^(actions|github)\//.test(action)) unpinned.add(use);
			}
			for (const step of steps) {
				const run = typeof step.run === 'string' ? step.run : '';
				const label = step.name ? `step “${step.name}”` : 'a step';
				const injected = UNTRUSTED.exec(run);
				if (injected) {
					b.find(
						'warning',
						where,
						`In ${label}, ${injected[0]} is pasted into a shell script. Whoever writes that text (a title, a branch name) can run commands here. Pass it through “env:” and use the variable instead.`,
					);
				}
				if (/::(set-output|save-state)\b/.test(run))
					b.find(
						'warning',
						where,
						`In ${label}, the ::set-output and ::save-state commands no longer work. Write to $GITHUB_OUTPUT or $GITHUB_STATE.`,
					);
			}
		}

		// A cycle in "needs" means none of those jobs can ever start.
		const state = new Map<string, 'visiting' | 'done'>();
		const visit = (job: string, trail: string[]): void => {
			if (state.get(job) === 'done') return;
			if (state.get(job) === 'visiting') {
				b.find(
					'problem',
					title,
					`The jobs ${[...trail.slice(trail.indexOf(job)), job].join(' → ')} need each other in a circle, so none can start.`,
				);
				return;
			}
			state.set(job, 'visiting');
			for (const needed of list<string>(jobs[job]?.needs).map(String))
				if (names.includes(needed)) visit(needed, [...trail, job]);
			state.set(job, 'done');
		};
		for (const job of names) visit(job, []);

		if (unpinned.size) {
			const shown = [...unpinned].slice(0, 4).join(', ');
			b.find(
				'note',
				title,
				`${plural(unpinned.size, 'third-party action is', 'third-party actions are')} pinned to a tag, which its owner can move (${shown}${unpinned.size > 4 ? '…' : ''}). Pin the full commit SHA for anything that sees secrets.`,
			);
		}
		if (noTimeout.length) {
			b.find(
				'note',
				many ? `${title} › ${noTimeout.join(', ')}` : noTimeout.join(', '),
				`${noTimeout.length === 1 ? 'Has' : 'Have'} no “timeout-minutes”, so a stuck job runs for up to six hours.`,
			);
		}
	}
	return `${plural(workflows.length, 'workflow')}, ${plural(jobCount, 'job')}`;
}

// ---- Reading --------------------------------------------------------------------------------

function classify(doc: unknown): Kind | undefined {
	if (!isObject(doc)) return undefined;
	if (isObject(doc.jobs) && ('on' in doc || 'true' in doc)) return 'actions';
	if (typeof doc.apiVersion === 'string' && typeof doc.kind === 'string') return 'kubernetes';
	if (isObject(doc.services)) return 'compose';
	if (isObject(doc.jobs)) return 'actions';
	return undefined;
}

const KIND_NAMES: Record<Kind, string> = {
	compose: 'docker-compose',
	kubernetes: 'Kubernetes',
	actions: 'GitHub Actions',
};

/** Work out what the files are and analyse them. Throws a message fit to show. */
export function analyze(sources: readonly Source[]): Analysis {
	const docs: { name: string; doc: Json; kind: Kind }[] = [];
	let unknown = 0;
	for (const source of sources) {
		if (!source.text.trim()) continue;
		const label = sources.length > 1 ? `${source.name}: ` : '';
		if (/^\s*\{\{[-\s]/m.test(source.text) || /:\s*\{\{\s*\./.test(source.text)) {
			throw new Error(
				`${label}This looks like a Helm or Go template. Render it first (for example with “helm template”) and open the result.`,
			);
		}
		for (const parsed of parseAllDocuments(source.text)) {
			const error = parsed.errors[0];
			if (error) throw new Error(`${label}That isn’t valid YAML: ${error.message.split('\n')[0]}`);
			const doc = parsed.toJS();
			// "kind: List" wraps other resources.
			const items = isObject(doc) && doc.kind === 'List' && Array.isArray(doc.items) ? doc.items : [doc];
			for (const item of items) {
				const kind = classify(item);
				if (kind) docs.push({ name: source.name, doc: item, kind });
				else if (item !== null && item !== undefined) unknown++;
			}
		}
	}
	const kind = (['kubernetes', 'compose', 'actions'] as const).find((k) => docs.some((d) => d.kind === k));
	if (!kind) {
		throw new Error(
			unknown || sources.some((s) => s.text.trim())
				? 'Couldn’t tell what this is. It should be a docker-compose file (with “services”), Kubernetes manifests (with “apiVersion” and “kind”) or a GitHub Actions workflow (with “on” and “jobs”).'
				: 'Nothing to read yet.',
		);
	}
	const mine = docs.filter((d) => d.kind === kind);
	const b = new Builder();
	let summary: string;
	if (kind === 'compose') summary = compose(mine[0]!.doc, b);
	else if (kind === 'kubernetes')
		summary = kubernetes(
			mine.map((d) => d.doc),
			b,
		);
	else summary = actions(mine, b);

	const skipped = docs.length - mine.length + unknown + (kind === 'compose' ? mine.length - 1 : 0);
	if (skipped)
		b.find(
			'note',
			'input',
			`${plural(skipped, 'other document was', 'other documents were')} left out: this view shows one kind of file at a time${kind === 'compose' ? ' and one compose file' : ''}.`,
		);
	const order: Level[] = ['problem', 'warning', 'note'];
	b.findings.sort((x, y) => order.indexOf(x.level) - order.indexOf(y.level));
	return {
		kind,
		kindName: KIND_NAMES[kind],
		summary,
		graph: { direction: 'LR', nodes: b.nodes, edges: b.edges },
		findings: b.findings,
	};
}

// ---- Mermaid --------------------------------------------------------------------------------

/** Text that Mermaid shows as written: its own syntax characters become character codes. */
export function escapeLabel(text: string): string {
	return text
		.replace(/[#&]/g, (c) => (c === '#' ? '#35;' : '#38;'))
		.replace(/"/g, '#quot;')
		.replace(/</g, '#lt;')
		.replace(/>/g, '#gt;')
		.replace(/`/g, '#96;')
		.replace(/[\r\n]+/g, ' ');
}

const SHAPES: Record<Shape, [string, string]> = {
	box: ['[', ']'],
	round: ['(', ')'],
	store: ['[(', ')]'],
	hex: ['{{', '}}'],
	pill: ['([', '])'],
};

const clip = (text: string, max = 60) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The graph as a Mermaid flowchart. */
export function toMermaid(graph: Graph): string {
	const ids = new Map(graph.nodes.map((node, index) => [node.id, `n${index}`]));
	const lines = [`flowchart ${graph.direction}`];
	const draw = (node: GraphNode, indent: string) => {
		const [open, close] = SHAPES[node.shape];
		lines.push(
			`${indent}${ids.get(node.id)}${open}"${node.label.map((line) => escapeLabel(clip(line))).join('<br/>')}"${close}`,
		);
	};
	const groups = [...new Set(graph.nodes.map((node) => node.group).filter((g): g is string => !!g))];
	for (const node of graph.nodes) if (!node.group) draw(node, '\t');
	groups.forEach((group, index) => {
		lines.push(`\tsubgraph g${index}["${escapeLabel(clip(group))}"]`);
		for (const node of graph.nodes) if (node.group === group) draw(node, '\t\t');
		lines.push('\tend');
	});
	for (const edge of graph.edges) {
		const from = ids.get(edge.from);
		const to = ids.get(edge.to);
		if (!from || !to) continue;
		const arrow = edge.dashed ? '-.->' : '-->';
		lines.push(`\t${from} ${arrow}${edge.label ? `|"${escapeLabel(clip(edge.label, 40))}"|` : ''} ${to}`);
	}
	return lines.join('\n');
}

export const LEVEL_TEXT: Record<Level, string> = { problem: 'Problem', warning: 'Warning', note: 'Note' };

export function findingsSummary(findings: readonly Finding[]): string {
	if (!findings.length) return 'Nothing to flag.';
	const count = (level: Level) => findings.filter((f) => f.level === level).length;
	return [
		count('problem') ? plural(count('problem'), 'problem') : '',
		count('warning') ? plural(count('warning'), 'warning') : '',
		count('note') ? plural(count('note'), 'note') : '',
	]
		.filter(Boolean)
		.join(', ');
}

/** The findings as Markdown, for a pull request or an issue. */
export function findingsReport(analysis: Analysis): string {
	const lines = [
		`# ${analysis.kindName} review`,
		'',
		`${analysis.summary}. ${findingsSummary(analysis.findings)}${analysis.findings.length ? '.' : ''}`,
		'',
	];
	for (const finding of analysis.findings)
		lines.push(`- **${LEVEL_TEXT[finding.level]}** (${finding.where}): ${finding.text}`);
	return lines.join('\n').trimEnd() + '\n';
}

// ---- Examples -------------------------------------------------------------------------------

export const EXAMPLES: Record<Kind, { label: string; text: string }> = {
	compose: {
		label: 'docker-compose: web shop',
		text: `services:
  proxy:
    image: caddy:2.8
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - caddy-data:/data
    depends_on: [web, api]
    restart: unless-stopped

  web:
    build: ./web
    restart: unless-stopped

  api:
    build: ./api
    environment:
      DATABASE_URL: postgres://shop@db/shop
      JWT_SECRET: change-me-please
    depends_on:
      db:
        condition: service_healthy
      cache:
        condition: service_started
    restart: unless-stopped

  worker:
    build: ./api
    command: ["node", "worker.js"]
    depends_on: [db, queue]

  db:
    image: postgres
    ports:
      - "5432:5432"
    volumes:
      - db-data:/var/lib/postgresql/data
    restart: unless-stopped

  cache:
    image: redis:7.4-alpine
    restart: unless-stopped

volumes:
  caddy-data:
  db-data:
`,
	},
	kubernetes: {
		label: 'Kubernetes: web app',
		text: `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: shop
spec:
  rules:
    - host: shop.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: web, port: { number: 80 } }
          - path: /api
            pathType: Prefix
            backend:
              service: { name: api, port: { number: 80 } }
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: { app: web }
  ports:
    - port: 80
      targetPort: 8080
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
      securityContext: { runAsNonRoot: true }
      containers:
        - name: web
          image: ghcr.io/example/shop-web:1.8.2
          ports: [{ containerPort: 8080 }]
          readinessProbe:
            httpGet: { path: /healthz, port: 8080 }
          resources:
            requests: { cpu: 100m, memory: 128Mi }
            limits: { memory: 256Mi }
---
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector: { app: shop-api }
  ports:
    - port: 80
      targetPort: 3000
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  selector:
    matchLabels: { app: api }
  template:
    metadata:
      labels: { app: api }
    spec:
      containers:
        - name: api
          image: ghcr.io/example/shop-api:latest
          envFrom:
            - configMapRef: { name: api-config }
          env:
            - name: DATABASE_PASSWORD
              valueFrom:
                secretKeyRef: { name: db-credentials, key: password }
          volumeMounts:
            - { name: uploads, mountPath: /uploads }
      volumes:
        - name: uploads
          persistentVolumeClaim: { claimName: uploads }
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: api-config
data:
  LOG_LEVEL: info
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: uploads
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests: { storage: 5Gi }
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: web
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: web }
  minReplicas: 3
  maxReplicas: 10
`,
	},
	actions: {
		label: 'GitHub Actions: build and deploy',
		text: `name: CI
on:
  push:
    branches: [main]
  pull_request:

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run lint

  test:
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
        node: [20, 22]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node }}
      - run: npm ci && npm test

  build:
    needs: [lint, test]
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - name: Say what is being built
        run: echo "Building \${{ github.event.pull_request.title }}"
      - run: npm ci && npm run build
      - uses: some-org/upload-site@main
        with:
          path: dist

  deploy:
    needs: build
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: cloud-vendor/deploy-action@v3
        with:
          token: \${{ secrets.DEPLOY_TOKEN }}
`,
	},
};
