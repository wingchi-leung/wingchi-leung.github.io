import './globals.css';
import type { Metadata } from 'next';
import localFont from 'next/font/local';
import Navigation from '@/components/Navigation';

const wordmarkFont = localFont({
  src: '../public/fonts/bubble-inlie.ttf',
  display: 'swap',
  variable: '--font-wordmark-loaded',
});

const taglineFont = localFont({
  src: '../public/fonts/agrandir-narrow.otf',
  display: 'swap',
  variable: '--font-tagline-loaded',
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || process.env.URL || 'https://wingchi-leung.github.io';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: '·�߹㲥 | AI Agent����ģ����ǰ�˹��̱ʼ�', template: '%s | ·�߹㲥' },
  description: '��¼ Transformer��Agent ���̡�Claude Code��MCP �� Next.js ��ʵս�ʼǣ��� 22 ƪ����ͼ������롣',
  openGraph: {
    title: '·�߹㲥 | AI Agent����ģ����ǰ�˹��̱ʼ�',
    description: '��¼ Transformer��Agent ���̡�Claude Code��MCP �� Next.js ��ʵս�ʼǣ��� 22 ƪ����ͼ������롣',
    url: `${siteUrl.replace(/\/$/, '')}/`,
    siteName: '·�߹㲥',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: '·�߹㲥 | AI Agent����ģ����ǰ�˹��̱ʼ�',
    description: '��¼ Transformer��Agent ���̡�Claude Code��MCP �� Next.js ��ʵս�ʼǣ��� 22 ƪ����ͼ������롣',
  },
  alternates: { canonical: `${siteUrl.replace(/\/$/, '')}/` },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" className={`${wordmarkFont.variable} ${taglineFont.variable}`}>
      <head>
        <link rel="icon" href="/favicon.png" type="image/png" />
      </head>
      <body>
        <a className="skip-link" href="#main-content">��������</a>
        <Navigation />
        <main id="main-content" className="site-main">
          {children}
        </main>
      </body>
    </html>
  );
}

