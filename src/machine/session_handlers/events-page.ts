import type { WebSocket } from 'ws';
import type { Page } from 'puppeteer-core';
import { sendResponse } from './events-helpers.js';

export interface PageFindData {
  action?: 'start' | 'next' | 'prev' | 'clear';
  query?: string;
}

export async function handlePageFind(
  ws: WebSocket,
  _sessionId: string,
  page: Page,
  data: PageFindData,
  requestType: string,
  requestId?: string | number
): Promise<void> {
  try {
    const action = data.action || 'start';
    const query = action === 'clear' ? '' : (data.query || '').trim();
    const result = await page.evaluate(
      (input: { action: PageFindData['action']; query: string }) => {
        type RemoteFindRange = {
          startContainer: Node;
          startOffset: number;
          endContainer: Node;
          endOffset: number;
        };
        type RemoteFindState = {
          query: string;
          ranges: RemoteFindRange[];
          current: number;
        };
        const remoteWindow = window as typeof window & { __remotePageFind?: RemoteFindState };
        const clearSelection = () => window.getSelection()?.removeAllRanges();
        const state = remoteWindow.__remotePageFind;
        const query = input.query.trim();

        if (input.action === 'clear' || !query) {
          remoteWindow.__remotePageFind = undefined;
          clearSelection();
          return { success: true, total: 0, current: 0, query: '' };
        }

        const buildRanges = (searchQuery: string): RemoteFindRange[] => {
          const ranges: RemoteFindRange[] = [];
          if (!document.body) return ranges;
          const lowerQuery = searchQuery.toLowerCase();
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
              const parent = node.parentElement;
              if (!parent || parent.closest('script, style, noscript, template')) return NodeFilter.FILTER_REJECT;
              return node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            },
          });
          let textNode = walker.nextNode();
          while (textNode) {
            const value = textNode.nodeValue || '';
            const lowerValue = value.toLowerCase();
            let offset = lowerValue.indexOf(lowerQuery);
            while (offset >= 0) {
              const range = document.createRange();
              range.setStart(textNode, offset);
              range.setEnd(textNode, offset + searchQuery.length);
              ranges.push({
                startContainer: range.startContainer,
                startOffset: range.startOffset,
                endContainer: range.endContainer,
                endOffset: range.endOffset,
              });
              offset = lowerValue.indexOf(lowerQuery, offset + lowerQuery.length);
            }
            textNode = walker.nextNode();
          }
          return ranges;
        };

        if (!state || state.query !== query) {
          const ranges = buildRanges(query);
          remoteWindow.__remotePageFind = { query, ranges, current: 0 };
        } else if (input.action === 'next') {
          state.current = (state.current + 1) % state.ranges.length;
        } else if (input.action === 'prev') {
          state.current = (state.current - 1 + state.ranges.length) % state.ranges.length;
        }

        const activeState = remoteWindow.__remotePageFind;
        if (!activeState || !activeState.ranges.length) {
          clearSelection();
          return { success: true, total: 0, current: 0, query };
        }

        const selectedRange = document.createRange();
        selectedRange.setStart(
          activeState.ranges[activeState.current].startContainer,
          activeState.ranges[activeState.current].startOffset
        );
        selectedRange.setEnd(
          activeState.ranges[activeState.current].endContainer,
          activeState.ranges[activeState.current].endOffset
        );
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(selectedRange);
        selectedRange.startContainer.parentElement?.scrollIntoView({
          block: 'center',
          inline: 'nearest',
          behavior: 'instant',
        });

        return {
          success: true,
          total: activeState.ranges.length,
          current: activeState.current + 1,
          query,
        };
      },
      { action, query }
    );
    sendResponse(ws, requestType, result, requestId);
  } catch (error: unknown) {
    sendResponse(ws, requestType, { success: false, error: (error as Error).message }, requestId);
  }
}
