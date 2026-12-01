import {lap} from './clock.ts';
import type {Config} from './config.ts';
import {findingsIn, type Finding} from './findings.ts';
import {sharingOf, togetherIn} from './imports.ts';
import {matcher} from './glob.ts';
import {linksOf, type Links} from './links.ts';
import {load, openCache, type Unreadable} from './load.ts';
import type {Module} from './module.ts';
import {namesOf} from './names.ts';
import {piecesOf} from './pieces.ts';
import {packagesIn, reachOf, type Packages, type Reach} from './projects.ts';
import {filesIn} from './repository.ts';
import {mayBeWorth, SMALLEST} from './worth.ts';

/** A repository, read. */
export type Project = {
	readonly root: string;
	readonly modules: readonly Module[];
	readonly unreadable: readonly Unreadable[];
	readonly packages: Packages;
	/** Every file git has or would add. */
	readonly files: readonly string[];
	/** Files git doesn't have yet. */
	readonly untracked: readonly string[];
	readonly links: Links;
	readonly reach: Reach;
	/** How many files had changed since the last time. */
	readonly parsed: number;
	/** Keeps what was read for the next time. */
	readonly keep: () => void;
};

export const readProject = async (root: string, config: Config): Promise<Project> => {
	lap('starting');
	const listing = filesIn(root);
	const cache = openCache(root);
	lap('reading the cache');
	const {all, untracked} = await listing;
	lap('listing files');
	const packages = packagesIn(all);
	const isIgnored = matcher(config.ignore);
	const {modules, unreadable, parsed, keep} = await load(
		root,
		all.filter(path => !isIgnored(path)),
		cache,
	);
	const links = linksOf(modules, packages, namesOf(root, all));
	lap(`parsing ${parsed}`);

	return {
		root,
		modules,
		unreadable,
		packages,
		files: all,
		untracked,
		links,
		reach: reachOf(packages, modules, links),
		parsed,
		keep,
	};
};

export const findAll = (project: Project, config: Config): Finding[] => {
	const pieces = piecesOf(project.modules, SMALLEST, mayBeWorth(config.saving));
	lap(`gathering ${pieces.length} pieces`);
	const findings = findingsIn(pieces, {
		links: project.links,
		sharing: alike => sharingOf(project, alike),
		together: alike => togetherIn(project, alike),
		saving: config.saving,
	});
	lap(`comparing them`);
	return findings;
};
