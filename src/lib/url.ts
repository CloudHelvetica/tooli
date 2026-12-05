/** Prefix an internal path with the configured base path. `url('/json')` → `/base/json`. */
export function url(path = '/'): string {
	const base = import.meta.env.BASE_URL.replace(/\/$/, '');
	return `${base}/${path.replace(/^\//, '')}`;
}
