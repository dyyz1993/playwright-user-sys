import { useCurrentUser, useRuntimeConfig } from '@/api/queries';
import { AppPage } from '@/components/shared/AppPage';
import { useMyCreditHistory, useMyStats } from '../api';
import { ApiKeyCard } from './ApiKeyCard';
import { ConnectionCard } from './ConnectionCard';
import { CreditHistoryCard } from './CreditHistoryCard';
import { CreditsCard } from './CreditsCard';
import { PasswordForm } from './PasswordForm';
import { ProfileInfoCard } from './ProfileInfoCard';

export default function ProfilePage() {
  const userQuery = useCurrentUser();
  const statsQuery = useMyStats();
  const creditsQuery = useMyCreditHistory();
  const configQuery = useRuntimeConfig();

  const user = userQuery.data;
  const isAdmin = user?.role === 'admin';

  return (
    <AppPage title="个人资料" description="你的账号信息、积分与连接方式">
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3 xl:items-start">
        <div className="min-w-0 xl:col-span-2 xl:col-start-1 xl:row-start-1">
          <ProfileInfoCard
            user={user}
            isPending={userQuery.isPending}
            isError={userQuery.isError}
            onRetry={() => void userQuery.refetch()}
          />
        </div>

        <div className="min-w-0 space-y-6 xl:col-start-3 xl:row-span-3 xl:row-start-1">
          <CreditsCard
            balance={user?.credits}
            stats={statsQuery.data}
            isPending={statsQuery.isPending}
            isError={statsQuery.isError}
            onRetry={() => void statsQuery.refetch()}
          />

          <ApiKeyCard userLoading={userQuery.isPending} />

          <ConnectionCard
            managerUrl={configQuery.data?.managerUrl}
            grpcPort={configQuery.data?.grpcPort}
            proxyPort={configQuery.data?.proxyPort}
            isPending={configQuery.isPending}
            isError={configQuery.isError}
            onRetry={() => void configQuery.refetch()}
          />
        </div>

        <div className="min-w-0 xl:col-span-2 xl:col-start-1 xl:row-start-2">
          <PasswordForm />
        </div>

        <div className="min-w-0 xl:col-span-2 xl:col-start-1 xl:row-start-3">
          <CreditHistoryCard
            items={creditsQuery.data}
            isAdmin={isAdmin}
            isPending={creditsQuery.isPending}
            isError={creditsQuery.isError}
            onRetry={() => void creditsQuery.refetch()}
          />
        </div>
      </div>
    </AppPage>
  );
}
