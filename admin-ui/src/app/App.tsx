import { RouterProvider } from 'react-router-dom';
import { createAppRouter } from '@/router';
import { BASE_PATH, toAppPath } from './config';
import { Providers } from './providers';
import { setUnauthorizedHandler } from './query-client';

// 路由器只建一次。放在组件里的话，StrictMode 下每次渲染都会新建一个，路由状态就丢了
const router = createAppRouter(BASE_PATH);

// 401：query-client.ts 负责清缓存，这里负责跳转。
// 登录页自己请求当前用户得到的 401 只表示「未登录」，不是登录失效；在登录页上不跳转
setUnauthorizedHandler(() => {
  const current = router.state.location;
  const appPath = toAppPath(current.pathname);
  if (appPath === '/login') return;
  const returnTo = `${appPath}${current.search}`;
  void router.navigate(`/login?returnTo=${encodeURIComponent(returnTo)}`, { replace: true });
});

export function App() {
  return (
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  );
}
