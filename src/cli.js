import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync, execFileSync } from 'node:child_process';
import { compile, parse } from './zolto.js';

const IS_DENO = typeof globalThis.Deno !== 'undefined';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.md': 'text/markdown; charset=utf-8',
  '.zl': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

// Single source of truth for the version string — computed once at module
// load and read from package.json, so it can never drift out of sync again.
function getVersion() {
  try {
    const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
  } catch {
    return 'unknown';
  }
}
const VERSION = getVersion();

function exec(cmd) {
  try {
    return execSync(cmd, { stdio: 'inherit' });
  } catch {
    process.exit(1);
  }
}

// Runs a tool via npx (Node.js fallback), distinguishing "not installed" from
// real lint/format failures.
function execTool(pkgName, cmd, notFoundMessage) {
  try {
    execSync(`npx --no-install ${pkgName} --version`, { stdio: 'ignore' });
  } catch {
    console.log(notFoundMessage);
    return;
  }
  try {
    execSync(cmd, { stdio: 'inherit' });
  } catch {
    process.exit(1);
  }
}

// Zero-dependency static file server: uses Deno.serve under Deno and node:http
// under Node.js, replacing `npx serve`.
function resolveSafeFile(rootDir, urlPathname) {
  const rootPath = path.resolve(rootDir);
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  let target = path.resolve(rootPath, rel);
  if (target !== rootPath && !target.startsWith(rootPath + path.sep)) {
    return null;
  }
  try {
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
      target = path.join(target, 'index.html');
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      return null;
    }
    return target;
  } catch {
    return null;
  }
}

function startStaticServer(rootDir, port = 3000) {
  const rootPath = path.resolve(rootDir);

  if (IS_DENO) {
    console.log(`Serving ${rootPath} at http://localhost:${port}/ (Deno.serve)`);
    globalThis.Deno.serve({ port }, (req) => {
      const url = new URL(req.url);
      const filePath = resolveSafeFile(rootPath, url.pathname);
      if (!filePath) {
        return new Response('Not Found', { status: 404 });
      }
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const data = fs.readFileSync(filePath);
      return new Response(data, {
        status: 200,
        headers: { 'content-type': contentType },
      });
    });
    return;
  }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://localhost:${port}`);
    const filePath = resolveSafeFile(rootPath, reqUrl.pathname);
    if (!filePath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(filePath).pipe(res);
  });

  server.listen(port, () => {
    console.log(`Serving ${rootPath} at http://localhost:${port}/`);
  });
}

export async function runCli(argv) {
  const args = argv.slice(2);
  const command = args[0] || 'help';

  switch (command) {
    case 'help':
      console.log(`
Zolto CLI v${VERSION}
Usage: zolto <command> [options]

Commands:
  create <dir>     Create a new Zolto project in <dir>
  init             Initialize a new Zolto configuration in the current directory
  build <file>     Build a .zl file to HTML
  render <file>    Alias for build
  preview <file>   Render and open preview in browser
  serve            Serve current directory on port 3000
  validate <file>  Parse and validate a .zl file for errors
  lint             Run syntax checks
  format           Format Zolto and Markdown files
  package          Package the current project
  publish          Publish the package
  test             Run the test suite
  doctor           Check system requirements and configuration
  version          Show version information
  help             Show this help message
      `.trim());
      break;

    case 'version':
      console.log(`Zolto v${VERSION}`);
      break;

    case 'init': {
      const config = {
        name: path.basename(process.cwd()),
        version: "1.0.0",
        type: "document",
        dependencies: {}
      };
      fs.writeFileSync('zolto.config.json', JSON.stringify(config, null, 2));
      console.log('Initialized zolto.config.json');
      break;
    }

    case 'create': {
      const dir = args[1];
      if (!dir) { console.error('Error: specify a directory name.'); process.exit(1); }
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.zl'), '# Welcome to Zolto\n\n@card\nThis is your new project.\n@/card');
      fs.writeFileSync(path.join(dir, 'zolto.config.json'), JSON.stringify({ name: dir, version: "1.0.0" }, null, 2));
      console.log(`Created new project in ${dir}`);
      break;
    }

    case 'validate':
    case 'build':
    case 'render':
    case 'preview': {
      const file = args[1];
      if (!file) {
        console.error('Error: Please specify a file.');
        process.exit(1);
      }
      let source;
      try {
        source = fs.readFileSync(path.resolve(file), 'utf8');
      } catch (e) {
        console.error(`Error: could not read "${file}" — ${e.code === 'ENOENT' ? 'file not found.' : e.message}`);
        process.exit(1);
      }
      const { errors, warnings } = parse(source);

      if (command === 'validate') {
        if (errors.length) {
          console.error(`Validation failed with ${errors.length} errors.`);
          errors.forEach(e => console.error(e));
          process.exit(1);
        } else {
          console.log(`Validation passed. ${warnings.length} warnings.`);
        }
      } else {
        const html = compile(source);
        const outFile = file.replace(/\.zl$/, '.html');
        fs.writeFileSync(path.resolve(outFile), html);
        console.log(`Successfully built ${outFile}`);

        if (command === 'preview') {
          const outDir = path.dirname(path.resolve(outFile));
          console.log(`Opening preview at http://localhost:3000/${path.basename(outFile)}`);
          startStaticServer(outDir, 3000);
        }
      }
      break;
    }

    case 'serve': {
      console.log('Starting local server...');
      startStaticServer('.', 3000);
      break;
    }

    case 'lint': {
      console.log('Running linter...');
      if (IS_DENO) {
        exec('deno lint src/ tests/');
      } else {
        execTool('eslint', 'npx eslint src/ tests/', 'ESLint is not installed. Run `npm install --save-dev eslint` to enable linting.');
      }
      break;
    }

    case 'format': {
      console.log('Running formatter...');
      if (IS_DENO) {
        exec('deno fmt src/ tests/ *.md');
      } else {
        execTool('prettier', 'npx prettier --write src/ tests/ *.md', 'Prettier is not installed. Run `npm install --save-dev prettier` to enable formatting.');
      }
      break;
    }

    case 'test': {
      console.log('Running tests...');
      if (IS_DENO) {
        exec('deno run --allow-read --allow-write --allow-run --allow-env tests/run-all.js');
      } else {
        exec('node tests/run-all.js');
      }
      break;
    }

    case 'package': {
      console.log('Packaging project...');
      const pkgName = path.basename(process.cwd()) + '.zlpackage';
      const excludes = ['node_modules', '.git', 'dist', 'dist-studio', '*.zlpackage', '.DS_Store']
        .map(p => `--exclude=${p}`);
      execFileSync('tar', ['-czf', pkgName, ...excludes, '.'], { stdio: 'inherit' });
      console.log(`Created ${pkgName}`);
      break;
    }

    case 'publish': {
      console.log('Publishing is not configured for this project.');
      break;
    }

    case 'doctor': {
      console.log('Zolto Doctor:');
      if (IS_DENO) {
        console.log('- Runtime: Deno v' + globalThis.Deno.version.deno);
        console.log('- Node.js Compat:', process.version);
      } else {
        console.log('- Node.js Version:', process.version);
      }
      console.log('- Platform:', process.platform);
      console.log('- Arch:', process.arch);
      console.log('- CWD:', process.cwd());
      const problems = [];
      if (!IS_DENO) {
        const requiredNode = 22;
        const majorVersion = parseInt(process.version.slice(1), 10);
        if (Number.isFinite(majorVersion) && majorVersion < requiredNode) {
          problems.push(`Node.js ${process.version} is below the required >=${requiredNode}.0.0 (see package.json "engines").`);
        }
      }
      if (problems.length) {
        console.log('Issues found:');
        problems.forEach(p => console.log('  - ' + p));
        process.exit(1);
      } else {
        console.log('Everything looks good!');
      }
      break;
    }

    default:
      console.log(`Unknown command '${command}'.`);
      console.log('Run `zolto help` for available commands.');
      process.exit(1);
  }
}
