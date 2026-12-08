import { useState } from 'react';
import { CopyButton } from '@/components/shared/CopyButton';
import { CodeBlock } from '@/components/shared/CodeBlock';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export type CodeSampleTab = 'curl' | 'node' | 'python';

export type CodeSampleTabsProps = {
  curl: string;
  node: string;
  python: string;
  /** 「复制 API Key」复制的是当前 Key（示例里永远是占位符）；还没有 Key 时不显示这个按钮 */
  apiKey: string | null;
};

type TabDef = { value: CodeSampleTab; label: string; language: string };

const TABS: TabDef[] = [
  { value: 'curl', label: 'cURL', language: 'bash' },
  { value: 'node', label: 'Node.js', language: 'javascript' },
  { value: 'python', label: 'Python', language: 'python' },
];

/** cURL / Node.js / Python 三个标签页 + 右上角「复制代码」「复制 API Key」 */
export function CodeSampleTabs({ curl, node, python, apiKey }: CodeSampleTabsProps) {
  const [tab, setTab] = useState<CodeSampleTab>('curl');
  const codeByTab: Record<CodeSampleTab, string> = { curl, node, python };

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as CodeSampleTab)} className="gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* 端点面板很窄时（目录收窄到 240px 的那一档）三个标签放不下一行：换行，不挤出内容区 */}
        <TabsList className="max-w-full flex-wrap group-data-[orientation=horizontal]/tabs:h-auto">
          {TABS.map((item) => (
            <TabsTrigger key={item.value} value={item.value}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {/* 端点面板很窄时（实时画面面板打开着的桌面宽度）放不下就换行，不挤到卡片边上 */}
        <div className="flex flex-wrap items-center gap-1">
          <CopyButton value={codeByTab[tab]} label="复制代码" testId="playground-copy-code" />
          {apiKey ? <CopyButton value={apiKey} label="复制 API Key" testId="playground-copy-api-key" /> : null}
        </div>
      </div>
      {TABS.map((item) => (
        <TabsContent key={item.value} value={item.value}>
          <CodeBlock
            code={codeByTab[item.value]}
            language={item.language}
            title={item.label}
            testId="playground-code"
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}
