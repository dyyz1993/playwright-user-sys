/**
 * sessions 表补充 error_message 列
 *
 * src/models/migrations.ts 的 createTables 早已创建该列，但经由本目录 knex 迁移
 * 建出来的库（pnpm migrate、单元测试的 SQLite）没有。机器离线结算
 * （SessionModel.markDisconnected 的 error 模式）要写这一列，缺列会让整个结算事务失败。
 *
 * 幂等：列已存在时跳过。
 */
export async function up(knex) {
  const hasColumn = await knex.schema.hasColumn('sessions', 'error_message');
  if (!hasColumn) {
    await knex.schema.alterTable('sessions', (table) => {
      // 与 src/models/migrations.ts 的 createTables 保持一致
      table.string('error_message').nullable();
    });
  }
}

export async function down(knex) {
  const hasColumn = await knex.schema.hasColumn('sessions', 'error_message');
  if (hasColumn) {
    await knex.schema.alterTable('sessions', (table) => {
      table.dropColumn('error_message');
    });
  }
}
