/**
 * ����ʱ���ɾ�̬ SEO �ļ�������������ʱִ�д��롣
 * �����public/sitemap.xml, public/robots.txt, public/llms.txt
 * �������º����� npm run build ���Զ����£�GitHub Actions ������ NEXT_PUBLIC_SITE_URL������/Netlify ���ֶ��������滻ռλ URL��
 */
const fs = require('fs');
const path = require('path');
const matter = require('gray-matter');

const baseUrl = (process.env.NEXT_PUBLIC_SITE_URL || process.env.URL || 'https://wingchi-leung.github.io').replace(/\/$/, '');
const siteName = '·�߹㲥';
const siteDescription = '��¼ Transformer��Agent ���̡�Claude Code��MCP �� Next.js ��ʵս�ʼǣ��� 22 ƪ����ͼ������롣';

const contentDir = path.join(process.cwd(), 'content', 'blogs');
const publicDir = path.join(process.cwd(), 'public');

function getPosts() {
  if (!fs.existsSync(contentDir)) return [];
  const files = fs.readdirSync(contentDir).filter((f) => f.endsWith('.md'));
  return files.map((filename) => {
    const filePath = path.join(contentDir, filename);
    const raw = fs.readFileSync(filePath, 'utf8');
    const { data } = matter(raw);
    return {
      slug: filename.replace(/\.md$/, ''),
      title: data.title || '����',
      date: data.date || new Date().toISOString(),
    };
  });
}

// ȷ�� public ����
if (!fs.existsSync(publicDir)) fs.mkdirSync(publicDir, { recursive: true });

const posts = getPosts();

// ----- sitemap.xml -----
const sitemapUrls = [
  { url: `${baseUrl}/`, lastmod: new Date().toISOString().slice(0, 10), priority: '1.0', changefreq: 'weekly' },
  ...posts.map((p) => ({
    url: `${baseUrl}/blog/${encodeURIComponent(p.slug)}/`,
    lastmod: (p.date && new Date(p.date).toISOString().slice(0, 10)) || new Date().toISOString().slice(0, 10),
    priority: '0.8',
    changefreq: 'weekly',
  })),
];

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls
  .map(
    (u) => `  <url>
    <loc>${escapeXml(u.url)}</loc>
    <lastmod>${u.lastmod}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`
  )
  .join('\n')}
</urlset>`;

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

fs.writeFileSync(path.join(publicDir, 'sitemap.xml'), sitemap, 'utf8');
console.log('Generated public/sitemap.xml');

// ----- robots.txt -----
const robots = `User-Agent: *
Allow: /

Sitemap: ${baseUrl}/sitemap.xml
`;
fs.writeFileSync(path.join(publicDir, 'robots.txt'), robots, 'utf8');
console.log('Generated public/robots.txt');

// ----- llms.txt (GEO / LLM ����) -----
const llmsLines = [
  `# ${siteName}`,
  '',
  `> ${siteDescription}`,
  '',
  '## ����',
  ...posts.map((p) => `- [${p.title}](${baseUrl}/blog/${encodeURIComponent(p.slug)}/): ${p.title}`),
  '',
  '## Optional',
  `- [��ҳ](${baseUrl}): �����б�`,
];
const llmsTxt = llmsLines.join('\n');
fs.writeFileSync(path.join(publicDir, 'llms.txt'), llmsTxt, 'utf8');
console.log('Generated public/llms.txt');

