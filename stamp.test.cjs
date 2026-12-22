// #region stamp tests
// Stamps small made-up sites in a scratch folder, one publish after another, each publish reading the one before it as the live site and as its kept copy.
// Run with `node --test`.
// #endregion




// #region dependencies
const assert
	= require('node:assert/strict');
const {spawnSync}
	= require('node:child_process');
const {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync}
	= require('node:fs');
const {tmpdir}
	= require('node:os');
const {dirname, join}
	= require('node:path');
const {afterEach, beforeEach, describe, test}
	= require('node:test');
// #endregion


// #region publishing a made-up site
let scratchFolder;
let publishCount;

beforeEach(() =>
{
	scratchFolder
		= mkdtempSync(join(tmpdir(), 'site-cachebust-'));
	publishCount
		= 0;
});

afterEach(() => rmSync(scratchFolder, {recursive: true, force: true}));

// Writes a folder of files, given as their texts keyed by path.
function writeFiles(folder, files)
{
	for (const [path, text] of Object.entries(files))
	{
		mkdirSync(dirname(join(folder, path)), {recursive: true});
		writeFileSync(join(folder, path), text);
	}
}

// Publishes a site, given as its files' texts keyed by path, under a version of its own: `publish1`, then `publish2`, and so on.
// - It gives back the version each file took, the published folder, and its kept copy's folder.
function publish(files)
{
	const last
		= join(scratchFolder, String(publishCount));
	publishCount++;
	const next
		= join(scratchFolder, String(publishCount));

	writeFiles(join(next, 'site'), files);
	const run
		= spawnSync(process.execPath, [join(__dirname, 'stamp.cjs')], {
			encoding: 'utf8',
			env:
			{
				...process.env,
				SITE_FOLDER: join(next, 'site'),
				STAGE_FOLDER: join(next, 'published'),
				LIVE_RUNTIME_FILE: join(last, 'published', 'cachebust.js'),
				KEPT_FOLDER: join(last, 'kept'),
				NEXT_KEPT_FOLDER: join(next, 'kept'),
				EXCLUDE: '',
				BUCKET_FILES: '',
				COMMIT: `publish${publishCount}`,
			},
		});
	assert.equal(run.status, 0, run.stderr);

	const runtime
		= readFileSync(join(next, 'published', 'cachebust.js'), 'utf8');

	return {
		versions: JSON.parse(runtime.match(/^var FILE_VERSIONS = (.*);$/m)[1]),
		published: join(next, 'published'),
		kept: join(next, 'kept'),
	};
}
// #endregion


// #region the tests
describe('a script that stands on its own', () =>
{
	const SITE
		=	{
				'index.html': '<script src="songs/menu.js"></script><script src="songs/game.js"></script><script src="game.js"></script>',
				'game.js': 'import("https://elsewhere.example/room.js");\n//# sourceMappingURL=game.js.map',
				'songs/menu.js': 'songs.menu = "AAAA";',
				'songs/game.js': 'songs.game = "BBBB";',
			};

	test('keeps its version while only another script changes', () =>
	{
		publish(SITE);
		const {versions, published}
			= publish({...SITE, 'game.js': `${SITE['game.js']}\nstart();`});

		assert.deepEqual(versions, {'game.js': 'publish2', 'songs/menu.js': 'publish1', 'songs/game.js': 'publish1'});
		assert.match(readFileSync(join(published, 'index.html'), 'utf8'), /"\/_v\/publish1\/songs\/menu\.js".*"\/_v\/publish1\/songs\/game\.js".*"\/_v\/publish2\/game\.js"/);
	});

	test('takes a new version once its own content changes', () =>
	{
		publish(SITE);
		const {versions}
			= publish({...SITE, 'songs/menu.js': 'songs.menu = "CCCC";'});

		assert.deepEqual(versions, {'game.js': 'publish1', 'songs/menu.js': 'publish2', 'songs/game.js': 'publish1'});
	});

	test('joins the others once a script names it', () =>
	{
		publish(SITE);
		const {versions}
			= publish({...SITE, 'game.js': 'import "./songs/menu.js";'});

		assert.deepEqual(versions, {'game.js': 'publish2', 'songs/menu.js': 'publish2', 'songs/game.js': 'publish1'});
	});
});

describe('a site with too many versions for its rules', () =>
{
	test('has the scripts of its oldest version take the newest', () =>
	{
		const headers
			= {'_headers': Array.from({length: 98}, (_, index) => `/page${index}\n  X-Page: ${index}`).join('\n\n')};
		const songs
			= {'a.js': 'song("A");', 'b.js': 'song("B");', 'c.js': 'song("C");'};
		publish({...headers, ...songs});
		const second
			= publish({...headers, ...songs, 'b.js': 'song("BB");'});
		const third
			= publish({...headers, ...songs, 'b.js': 'song("BB");', 'c.js': 'song("CC");'});

		assert.deepEqual(second.versions, {'a.js': 'publish1', 'b.js': 'publish2', 'c.js': 'publish1'});
		assert.deepEqual(third.versions, {'a.js': 'publish3', 'b.js': 'publish2', 'c.js': 'publish3'});
	});
});

describe('scripts that bring each other in move together', () =>
{
	// - Each case is a site whose first script changes, and whose every other script must move with it.
	const CASES
		=	{
				'by an import': {'main.js': 'import {a} from "./parts/a.js";', 'parts/a.js': 'export const a = 1;'},
				'by an import with no spaces': {'main.js': 'import{a}from"./a.js";', 'a.js': 'const a=1;export{a};'},
				'by an export from another': {'main.js': 'export * from "./a.js";', 'a.js': 'export const a = 1;'},
				'by an address with a query worked out as it runs': {'main.js': 'import(`./a.js?ask=${tries}`);', 'a.js': 'export const a = 1;'},
				'by an address worked out as it runs': {'main.js': 'import(`./levels/${number}.js`);', 'levels/1.js': 'level(1);', 'levels/2.js': 'level(2);'},
				'by an address joined on as it runs': {'main.js': 'import("./levels/" + name);', 'levels/one.mjs': 'level(1);'},
				'by an address kept in a list': {'main.js': 'const parts = ["parts/a.js"]; import("./" + parts[0]);', 'parts/a.js': 'part();'},
				'by an encoded address': {'main.js': 'import("./my%20part.js");', 'my part.js': 'part();'},
				'from a folder beside it': {'app/main.js': 'import "../parts/a.js";', 'parts/a.js': 'part();'},
				'by a module that works out addresses from its own': {'main.js': 'new URL(`${name}.js`, import.meta.url);', 'parts/a.js': 'part();'},
				'by a worker that brings in others': {'worker.js': 'importScripts(name);', 'a.js': 'part();'},
				'by a worker that a script starts': {'main.js': 'new Worker("worker.js");', 'worker.js': 'work();'},
			};

	for (const [name, scripts] of Object.entries(CASES))
	{
		test(name, () =>
		{
			const changing
				= Object.keys(scripts)[0];
			publish(scripts);
			const {versions}
				= publish({...scripts, [changing]: `${scripts[changing]}\nmore();`});

			assert.deepEqual(versions, Object.fromEntries(Object.keys(scripts).map((path) => [path, 'publish2'])));
		});
	}

	test('and stay where they are while none of them changes', () =>
	{
		const site
			= {'main.js': 'import "./a.js";', 'a.js': 'part();', 'song.js': 'song("A");'};
		publish(site);

		assert.deepEqual(publish({...site, 'song.js': 'song("B");'}).versions, {'main.js': 'publish1', 'a.js': 'publish1', 'song.js': 'publish2'});
	});
});

describe('a page left open across a publish', () =>
{
	const SITE
		= {'main.js': 'import "./a.js";', 'a.js': 'part("A");', 'song.js': 'song("A");', 'other-song.js': 'other("A");'};

	// The text a published site answers at a versioned address, or nothing when it holds no such file.
	const read
		= ({published}, address) => existsSync(join(published, '_v', address)) ? readFileSync(join(published, '_v', address), 'utf8') : undefined;

	test('still finds each script it opened with, for a day', () =>
	{
		publish(SITE);
		const second
			= publish({...SITE, 'a.js': 'part("B");', 'song.js': 'song("B");'});
		const third
			= publish({...SITE, 'a.js': 'part("C");', 'song.js': 'song("B");'});

		assert.deepEqual([read(second, 'publish1/a.js'), read(second, 'publish1/song.js'), read(second, 'publish2/a.js')], ['part("A");', 'song("A");', 'part("B");']);
		assert.deepEqual([read(third, 'publish1/a.js'), read(third, 'publish1/song.js'), read(third, 'publish2/a.js'), read(third, 'publish3/a.js')], ['part("A");', 'song("A");', 'part("B");', 'part("C");']);
		assert.match(readFileSync(join(third.published, '_headers'), 'utf8'), /\/_v\/publish1\/\*[\s\S]*\/_v\/publish2\/\*[\s\S]*\/_v\/publish3\/\*/);
	});

	test('lets a copy go once it has stopped for a day, though its version still serves another script', () =>
	{
		publish(SITE);
		const second
			= publish({...SITE, 'song.js': 'song("B");'});
		const timesFile
			= join(second.kept, 'scripts.json');
		const times
			= JSON.parse(readFileSync(timesFile, 'utf8'));
		assert.equal(times['publish1/other-song.js'], null);
		writeFileSync(timesFile, JSON.stringify({...times, 'publish1/song.js': new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()}));
		const third
			= publish({...SITE, 'song.js': 'song("C");'});

		assert.deepEqual([read(third, 'publish1/song.js'), read(third, 'publish1/other-song.js'), read(third, 'publish2/song.js')], [undefined, 'other("A");', 'song("B");']);
	});

	test('still finds them when the kept copy names whole versions', () =>
	{
		const first
			= publish(SITE);
		writeFileSync(join(first.kept, 'scripts.json'), JSON.stringify({publish1: null}));
		const second
			= publish({...SITE, 'a.js': 'part("B");'});

		assert.deepEqual([read(second, 'publish1/main.js'), read(second, 'publish1/a.js'), read(second, 'publish1/song.js')], [SITE['main.js'], 'part("A");', 'song("A");']);
	});
});
// #endregion