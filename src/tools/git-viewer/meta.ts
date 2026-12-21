import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Git Repository Viewer',
	description:
		'Open a Git repository from a folder, zip or tar and browse its history, branches, tags, diffs and files at any commit — without Git installed and without uploading your code.',
	icon: 'git-branch',
	category: 'data',
	accepts: ['.zip', '.tar', '.tgz', '.tar.gz', 'application/zip', 'application/x-tar'],
	keywords: [
		'git',
		'repository',
		'repo',
		'git log',
		'commit history',
		'diff',
		'branches',
		'tags',
		'.git',
		'packfile',
		'git show',
		'gitk',
		'source code',
		'blame',
		'recover',
	],
	credits: [{ name: 'jsdiff', url: 'https://github.com/kpdecker/jsdiff' }],
});
