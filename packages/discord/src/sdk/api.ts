import FormData from 'form-data';
import axios from 'axios';
import { type AxiosRequestConfig } from 'axios';
import { Readable } from 'stream';
import { MessageData } from './typings.js';
import { getDiscordConfig } from '../config.js';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { createPicFrom } from './createPicFrom.js';
import { createAxiosInstance } from './instance.js';
export const API_URL = 'https://discord.com/api/v10';
export const CDN_URL = 'https://cdn.discordapp.com';

/**
 * api接口
 */
export class DCAPI {
  /**
   * 基础请求
   * @param opstion
   * @returns
   */
  request(options: AxiosRequestConfig): Promise<any> {
    const value = getDiscordConfig();
    const token = value.token;
    const requestConfig = value.request_config ?? {};

    if (value.request_proxy) {
      requestConfig.httpsAgent = new HttpsProxyAgent(value.request_proxy);
    }
    const service = axios.create({
      ...requestConfig,
      baseURL: API_URL,
      timeout: 6000,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bot ${token}`
      }
    });

    return createAxiosInstance(service, options);
  }

  /**
   * cdn基础请求
   * @param options
   * @returns
   */
  requestCDN(options: AxiosRequestConfig) {
    return this.request({
      baseURL: CDN_URL,
      ...options
    });
  }

  /**
   * 创建用户url地址
   * @param userId
   * @param avatarHash
   * @returns
   */
  userAvatar(userId: string, avatarHash: string) {
    return `${CDN_URL}/avatars/${userId}/${avatarHash}.png`;
  }

  /**
   *
   * @param userId
   * @param avatarHash
   * @returns
   */
  getUserUrl(userId: string, avatarHash: string) {
    const url = `/avatars/${userId}/${avatarHash}.png`;

    return this.requestCDN({
      url: url,
      method: 'get'
    });
  }

  /**
   *
   * @param channelId
   * @param data
   * @param headers
   * @returns
   */
  async channelsMessagesForm(channelId: string, param: MessageData = {}, img?: string | Buffer | Readable | Buffer[]) {
    const formData = new FormData();

    // Discord multipart 规范：结构化字段统一塞进 payload_json，文件用 files[0]/files[1]...
    // 否则数组类字段（embeds / components / attachments）会被强转为字符串，导致 4000 Arrays are not supported
    const files = Array.isArray(img) ? img : img ? [img] : [];

    for (const [index, file] of files.entries()) {
      const from = await createPicFrom(file, param.attachments?.[index]?.filename);

      if (!from) { throw new Error('Discord 附件读取失败'); }
      formData.append(`files[${index}]`, from.picData, from.name);
    }

    formData.append('payload_json', JSON.stringify(param ?? {}));

    return this.request({
      method: 'post',
      url: `channels/${channelId}/messages`,
      data: formData,
      headers: {
        'Content-Type': 'multipart/form-data'
      }
    });
  }

  /**
   *
   * @param channelId
   * @param data
   * @param headers
   * @returns
   */
  channelsMessages(channelId: string, data: MessageData = {}) {
    return this.request({
      method: 'post',
      url: `channels/${channelId}/messages`,
      data: data
    });
  }

  /**
   * ************
   * 消息-图片接口
   * ***********
   */
  /**
   * 创建form
   * @param image
   * @param msgId
   * @param content
   * @param name
   * @returns
   */
  async createFrom(image: Buffer, msgId: string, content: any, Name = 'image.jpg') {
    const from = await createPicFrom(image, Name);

    if (!from) {
      return false;
    }
    const { picData, name } = from;
    const formdata = new FormData();

    formdata.append('msg_id', msgId);
    if (typeof content === 'string') {
      formdata.append('content', content);
    }
    formdata.append('file_image', picData, name);

    return formdata;
  }

  /**
   * 发送buffer图片
   * @param id 传子频道id
   * @param message {消息编号,图片,内容}
   * @returns
   */
  async postImage(
    channelId: string,
    message: {
      msg_id: string;
      image: Buffer;
      content?: string;
      name?: string;
    }
  ): Promise<any> {
    const formdata = await this.createFrom(message.image, message.msg_id, message.content, message.name);

    if (!formdata) {
      return false;
    }
    const dary = formdata.getBoundary();

    return this.request({
      method: 'post',
      url: `/channels/${channelId}/messages`,
      headers: {
        'Content-Type': `multipart/form-data; boundary=${dary}`
      },
      data: formdata
    });
  }

  /**
   * ***********
   * 应用程序角色连接元数据接口
   * **********
   */
  /**
   *
   * 获取应用程序角色连接元数据记录
   */
  applicationRoleConnectionsMetadata(applicationId: string) {
    return this.request({
      method: 'get',
      url: `/applications/${applicationId}/role-connections/metadata`
    });
  }
  /**
   *
   * 更新应用程序角色连接元数据记录
   */
  applicationRoleConnectionsMetadataUpdate(applicationId: string) {
    return this.request({
      method: 'put',
      url: `/applications/${applicationId}/role-connections/metadata`
    });
  }

  /**
   * ********
   * 用户api
   * *******
   */

  /**
   * 获取当前用户详情
   * @param message
   * @returns
   */
  usersMe() {
    return this.request({
      method: 'get',
      url: '/users/@me'
    });
  }

  /**
   * 根据id获取用户详情
   * @param message
   * @returns
   */
  userMessage(userId: string) {
    return this.request({
      method: 'get',
      url: `/users/${userId}`
    });
  }

  /**
   * 获取当前用户频道
   * @param params :{获取该频道 Id 之前的频道,获取该频道Id后的频道,返回的最大频道数量 (1-200),在响应中包括大概的成员和存在计数 }
   * @returns
   */
  usersMeGuilds(
    params: {
      before?: string;
      after?: string;
      limit: number;
      with_counts: boolean;
    } | null
  ) {
    return this.request({
      method: 'get',
      url: '/users/@me/guilds',
      params
    });
  }
  /**
   * *********
   * 获取当前用户频道成员
   * *********
   */
  usersMeGuildsMember(guildId: string) {
    return this.request({
      method: 'get',
      url: `/users/@me/guilds/${guildId}/member`
    });
  }
  /**
   * *********
   * 获取频道成员
   * *********
   */
  guildsMember(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/member`
    });
  }
  /**
   * *********
   * 离开频道
   * *********
   */
  usersMeGuildsDelete(guildId: string) {
    return this.request({
      method: 'DELETE',
      url: `/users/@me/guilds/${guildId}`
    });
  }
  /**
   * *********
   * 创建DM
   * *********
   */
  userMeChannels(recipientId: string) {
    return this.request({
      method: 'post',
      url: '/user/@me/channels',
      data: {
        recipient_id: recipientId
      }
    });
  }

  /**
   * ********
   * 应用api
   * *******
   */

  /**
   * *********
   * 获取当前应用程序
   * *********
   */
  applicationsMe() {
    return this.request({
      method: 'GET',
      url: '/applications/@me'
    });
  }

  /**
   * *********
   * 编辑当前应用程序
   * *********
   */
  applicationsMeUpdate() {
    return this.request({
      method: 'PATCH',
      url: '/applications/@me'
    });
  }

  /**
   * *********
   * 获取当前用户连接
   * *********
   */
  usersMeConnections() {
    return this.request({
      method: 'GET',
      url: '/users/@me/connections'
    });
  }
  /**
   * *********
   * 获取当前用户应用程序角色连接
   * *********
   */
  usersMeApplicationsRoleConnection(applicationId: string) {
    return this.request({
      method: 'GET',
      url: `/users/@me/applications/${applicationId}/role-connection`
    });
  }
  /**
   * *********
   * 更新当前用户应用程序角色连接
   * *********
   */
  usersMeApplicationsRoleConnectionUpdate(applicationId: string) {
    return this.request({
      method: 'PUT',
      url: `/users/@me/applications/${applicationId}/role-connection`
    });
  }
  /**
   * **********
   * 频道api
   * **********
   */

  /**
   * *********
   * 创建频道
   * *********
   */
  guildsCreate() {
    return this.request({
      method: 'post',
      url: '/guilds'
    });
  }
  /**
   * *********
   * 获取频道
   * *********
   */
  guild(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}`
    });
  }
  /**
   * *********
   * 获取频道预览
   * *********
   */
  guildsPreview(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/preview`
    });
  }
  /**
   * *********
   * 修改频道
   * *********
   */
  guildsUpdate(guildId: string, data?: any) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}`,
      data
    });
  }

  /**
   * *********
   * 删除频道
   * *********
   */
  guildsDelete(guildId: string) {
    return this.request({
      method: 'DELETE',
      url: `/guilds/${guildId}`
    });
  }
  /**
   * *********
   * 列出活跃的频道线程
   * *********
   */
  guildsThreadsActive(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/threads/active`
    });
  }
  /**
   * *********
   * 获取频道成员消息
   * *********
   */
  getGuildMember(guildId: string, userId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/members/${userId}`
    });
  }
  /**
   * *********
   * 列出频道成员
   * *********
   */
  guildsMembers(guildId: string, params?: { limit: number; after?: string }) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/members`,
      params
    });
  }
  /**
   * *********
   * 搜索频道成员
   * *********
   */
  guildsMembersSearch(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/members/search`
    });
  }
  /**
   * *********
   * 添加频道成员
   * *********
   */
  guildsMembersAdd(guildId: string, userId: string) {
    return this.request({
      method: 'put',
      url: `/guilds/${guildId}/members/${userId}`
    });
  }

  /**
   * *********
   * 修改频道成员
   * *********
   */
  guildsMembersUpdate(guildId: string, userId: string, data?: any) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/members/${userId}`,
      data
    });
  }

  /**
   * *********
   * 修改当前成员
   * *********
   */
  guildsMembersMeNick(guildId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/members/@me/nick`
    });
  }
  /**
   * *********
   * 修改当前用户昵称
   * *********
   */
  guildsMembersMeNickUpdate(guildId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/members/@me/nick`
    });
  }
  /**
   * *********
   * 获取频道角色
   * *********
   */
  guildsRoles(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/roles`
    });
  }
  /**
   * *********
   * 创建频道角色
   * *********
   */
  guildsRolesCreate(guildId: string, data?: any) {
    return this.request({
      method: 'post',
      url: `/guilds/${guildId}/roles`,
      data
    });
  }
  /**
   * *********
   * 修改频道角色位置
   * *********
   */
  guildsRolesUpdate(guildId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/roles`
    });
  }
  /**
   * *********
   * 修改频道角色
   * *********
   */
  guildsRolesUpdateById(guildId: string, roleId: string, data?: any) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/roles/${roleId}`,
      data
    });
  }
  /**
   * *********
   * 添加频道成员角色
   * *********
   */
  guildsMEmbersRolesAdd(guildId: string, userId: string, roleId: string) {
    return this.request({
      method: 'put',
      url: `/guilds/${guildId}/members/${userId}/roles/${roleId}`
    });
  }
  /**
   * *********
   * 删除频道成员角色
   * *********
   */
  guildsMembersRolesDelete(guildId: string, userId: string, roleId: string) {
    return this.request({
      method: 'DELETE',
      url: `/guilds/${guildId}/members/${userId}/roles/${roleId}`
    });
  }
  /**
   * *********
   * 删除频道角色
   * *********
   */
  guildsRolesDelete(guildId: string, roleId: string) {
    return this.request({
      method: 'DELETE',
      url: `/guilds/${guildId}/roles/${roleId}`
    });
  }
  /**
   * *********
   * 删除频道成员
   * *********
   */
  guildsMembersDelete(guildId: string, userId: string) {
    return this.request({
      method: 'DELETE',
      url: `/guilds/${guildId}/members/${userId}`
    });
  }
  /**
   * *********
   * 获取频道禁令
   * *********
   */
  guildsBans(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/bans`
    });
  }
  /**
   * *********
   * 获得频道禁令
   * *********
   */
  guildsBansDelete(guildId: string, userId: string) {
    return this.request({
      method: 'DELETE',
      url: `/guilds/${guildId}/bans/${userId}`
    });
  }

  /**
   * *********
   * 创建频道禁令
   * *********
   */
  guildsBansCreateByUserId(guildId: string, userId: string) {
    return this.request({
      method: 'PUT',
      url: `/guilds/${guildId}/bans/${userId}`
    });
  }
  /**
   * *********
   * 解除频道禁令
   * *********
   */
  guildsBansDeleteByUserId(guildId: string, userId: string) {
    return this.request({
      method: 'DELETE',
      url: `/guilds/${guildId}/bans/${userId}`
    });
  }
  /**
   * *********
   * 修改频道MFA级别
   * *********
   */
  guildsMfa(guildId: string) {
    return this.request({
      method: 'post',
      url: `/guilds/${guildId}/mfa`
    });
  }
  /**
   * *********
   * 获取频道修剪数量
   * *********
   */
  guildsPrune(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/prune`
    });
  }
  /**
   * *********
   * 开始频道修剪
   * *********
   */
  guildsPruneUpdate(guildId: string) {
    return this.request({
      method: 'post',
      url: `/guilds/${guildId}/prune`
    });
  }
  /**
   * *********
   * 获取频道邀请
   * *********
   */
  guildsInvites(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/invites`
    });
  }
  /**
   * *********
   * 获取频道集成
   * *********
   */
  guildsIntegrations(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/integrations`
    });
  }
  /**
   * *********
   * 删除频道集成
   * *********
   */
  guildsDeleteByIntegrationsId(guildId: string, integrationId: string) {
    return this.request({
      method: 'DELETE',
      url: `/guilds/${guildId}/${integrationId}`
    });
  }
  /**
   * *********
   * 获取频道小部件设置
   * *********
   */
  guildsWidget(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/widget`
    });
  }
  /**
   * *********
   * 修改频道小部件
   * *********
   */
  guildsWidgetUpdate(guildId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/widget`
    });
  }
  /**
   * *********
   * 获取频道小部件
   * *********
   */
  guildsWidgetJSON(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/widget.json`
    });
  }
  /**
   * *********
   * 获取频道个性网址
   * *********
   */
  guildVanityUrl(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/vanity-url`
    });
  }
  /**
   * *********
   * 获取频道小部件图像
   * *********
   */
  guildsWidgetPNG(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/widget.png`
    });
  }
  /**
   * *********
   * 获取频道欢迎屏幕
   * *********
   */
  guildsWelconScreen(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/welcome-screen`
    });
  }
  /**
   * *********
   * 修改频道欢迎界面
   * *********
   */
  guildsWelconmeScreen(guildId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/welcome-screen`
    });
  }
  /**
   * *********
   * 获取频道入职
   * *********
   */
  guildsOnboarding(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/onboarding`
    });
  }
  /**
   * *********
   * 修改频道入职
   * *********
   */
  guildsOnboardingUpdate(guildId: string) {
    return this.request({
      method: 'PUT',
      url: `/guilds/${guildId}/onboarding`
    });
  }
  /**
   * *********
   * 获取公会审核日志
   * *********
   */
  guildsAuditLogs(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/audit-logs`
    });
  }
  /**
   * *********
   * 获取自动审核规则
   * *********
   */
  guildsAutoModerationsRules(guildId: string, autoModerationRuleId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/auto-moderation/rules/${autoModerationRuleId}`
    });
  }
  /**
   * *********
   * 创建自动审核规则
   * *********
   */
  guildsAutoModerationRulesCreate(guildId: string) {
    return this.request({
      method: 'POST',
      url: `/guilds/${guildId}/auto-moderation/rules`
    });
  }
  /**
   * *********
   * 修改自动审核规则
   * *********
   */
  guildsAutoModerationsRulesUpdate(guildId: string, autoModerationRuleId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/auto-moderation/rules/${autoModerationRuleId}`
    });
  }
  /**
   * *********
   * 删除自动审核规则
   * *********
   */
  guildsAutoModerationsRulesDelete(guildId: string, autoModerationRuleId: string) {
    return this.request({
      method: 'DELETE',
      url: `/guilds/${guildId}/auto-moderation/rules/${autoModerationRuleId}`
    });
  }
  /**
   * ************
   * 子频道api
   * ***********
   */

  /**
   * *********
   * 获取所有子频道
   * *********
   */
  guildsanyChannels(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/channels`
    });
  }
  /**
   * *********
   * 获取子频道
   * *********
   */
  guildsChannels(channelId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}`
    });
  }
  /**
   * *********
   * 修改子频道
   * *********
   */
  guildsChannelsUpdate(channelId: string, data?: any) {
    return this.request({
      method: 'PATCH',
      url: `/channels/${channelId}`,
      data
    });
  }
  /**
   * *********
   * 删除子频道
   * *********
   */
  guildsChannelsDELETE(channelId: string) {
    return this.request({
      method: 'DELETE',
      url: `/channels/${channelId}`
    });
  }
  /**
   * *********
   * 创建子频道
   * *********
   */
  guildsChannelsCreate(guildId: string, data?: any) {
    return this.request({
      method: 'post',
      url: `/guilds/${guildId}/channels`,
      data
    });
  }
  /**
   * *********
   * 修改子频道位置
   * *********
   */
  guildsChannelsUpdateposi(guildId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/channels`
    });
  }

  /**
   * *********
   * 获取频道邀请
   * *********
   */
  getChannelInvites(channelId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/invites`
    });
  }
  /**
   * *********
   * 创建频道邀请
   * *********
   */
  createChannelInvites(channelId: string) {
    return this.request({
      method: 'POST',
      url: `/channels/${channelId}/invites`
    });
  }
  /**
   * *********
   * 删除频道邀请
   * *********
   */
  deleteChannelInvites(channelId: string) {
    return this.request({
      method: 'POST',
      url: `/channels/${channelId}/invites`
    });
  }

  /**
   * *********
   *触发输入指示器
   * *********
   */
  triggerTypingIndicator(channelId: string) {
    return this.request({
      method: 'POST',
      url: `/channels/${channelId}/typing`
    });
  }

  /**
   * *********
   *群组 DM 添加收件人
   * *********
   */
  groupDMAddRecipient(channelId: string, userId: string) {
    return this.request({
      method: 'put',
      url: `/channels/${channelId}/recipients/${userId}`
    });
  }
  /**
   * *********
   *群组DM删除收件人
   * *********
   */
  groupDMdeleteRecipient(channelId: string, userId: string) {
    return this.request({
      method: 'delete',
      url: `/channels/${channelId}/recipients/${userId}`
    });
  }
  /**
   * *********
   *启动消息开始线程
   * *********
   */
  startThreadfromMessage(channelId: string, messageId: string) {
    return this.request({
      method: 'post',
      url: `/channels/${channelId}/messages/${messageId}/threads`
    });
  }
  /**
   * *********
   *启动没有消息的线程
   * *********
   */
  startThreadwithoutMessag(channelId: string) {
    return this.request({
      method: 'post',
      url: `/channels/${channelId}/threads`
    });
  }
  /**
   * *********
   *在论坛或媒体频道中启动话题
   * *********
   */
  startThreadinForum(channelId: string) {
    return this.request({
      method: 'post',
      url: `/channels/${channelId}/threads`
    });
  }
  /**
   * *********
   *加入话题
   * *********
   */
  joinThread(channelId: string) {
    return this.request({
      method: 'PUT',
      url: `/channels/${channelId}/thread-members/@me`
    });
  }
  /**
   * *********
   *添加话题成员
   * *********
   */
  addThreadMember(channelId: string, userId: string) {
    return this.request({
      method: 'PUT',
      url: `/channels/${channelId}/thread-members/${userId}`
    });
  }
  /**
   * *********
   *删除话题
   * *********
   */
  leavethread(channelId: string) {
    return this.request({
      method: 'delete',
      url: `/channels/${channelId}/thread-members/@me`
    });
  }
  /**
   * *********
   *删除线程成员
   * *********
   */
  removeThreadMember(channelId: string, userId: string) {
    return this.request({
      method: 'delete',
      url: `/channels/${channelId}/thread-members/${userId}`
    });
  }
  /**
   * *********
   *获取线程成员
   * *********
   */
  getThreadMember(channelId: string, userId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/thread-members/${userId}`
    });
  }
  /**
   * *********
   *列出线程成员
   * *********
   */
  listThreadMembers(channelId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/thread-members`
    });
  }
  /**
   * *********
   *列出公共存档主题
   * *********
   */
  listPublicArchivedThread(channelId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/threads/archived/public`
    });
  }
  /**
   * *********
   *列出私有存档线程
   * *********
   */
  listPrivateArchivedThreads(channelId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/threads/archived/private`
    });
  }
  /**
   * *********
   *列出已加入的私人存档主题
   * *********
   */
  listoinedPrivateThreads(channelId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/users/@me/threads/archived/private`
    });
  }

  /**
   * ***********
   * 频道身份api
   * ***********
   */

  /**
   * **********
   * 子频道权限api
   * **********
   */

  /**
   * *********
   * 编辑频道权限
   * *********
   */
  editChannelPermissions(channelId: string, overwriteId: string) {
    return this.request({
      method: 'PATCH',
      url: `/channels/${channelId}/permissions/${overwriteId}`
    });
  }
  /**
   * *********
   * 删除频道权限
   * *********
   */
  deleteChannelPermissions(channelId: string, overwriteId: string) {
    return this.request({
      method: 'delete',
      url: `/channels/${channelId}/permissions/${overwriteId}`
    });
  }
  /**
   * *******
   * 消息api
   * ********
   */

  /**
   * *********
   * 获取子频道消息
   * *********
   */
  guildsChannelsanymessages(channelId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/messages`
    });
  }
  /**
   * *********
   * 获取单条子频道消息
   * *********
   */
  guildsChannelsmessages(channelId: string, messageId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/messages/${messageId}`
    });
  }
  /**
   * *********
   * 创建子频道消息
   * *********
   */
  guildsChannelscreatmess(channelId: string) {
    return this.request({
      method: 'post',
      url: `/channels/${channelId}/messages`
    });
  }
  /**
   * *********
   * 交叉发布消息
   * *********
   */
  crosspostmessages(channelId: string, messageId: string) {
    return this.request({
      method: 'POST',
      url: `/channels/${channelId}/messages/${messageId}/crosspost`
    });
  }

  /**
   * *********
   * 创造反应
   * *********
   */
  createareaction(channelId: string, messageId: string, emoji: string) {
    return this.request({
      method: 'PUT',
      url: `/channels/${channelId}/messages/${messageId}/reactions/${emoji}/@me`
    });
  }
  /**
   * *********
   * 删除自己的反应
   * *********
   */
  deleteownreaction(channelId: string, messageId: string, emoji: string) {
    return this.request({
      method: 'DELETE',
      url: `/channels/${channelId}/messages/${messageId}/reactions/${emoji}/@me`
    });
  }
  /**
   * *********
   * 删除别人的反应
   * *********
   */
  deleteareuserction(channelId: string, messageId: string, emoji: string, userId: string) {
    return this.request({
      method: 'DELETE',
      url: `/channels/${channelId}/messages/${messageId}/reactions/${emoji}/${userId}`
    });
  }
  /**
   * *********
   * 获取反应
   * *********
   */
  getownreaction(channelId: string, messageId: string, emoji: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/messages/${messageId}/reactions/${emoji}`
    });
  }
  /**
   * *********
   * 删除所有反应
   * *********
   */
  deleteAllreaction(channelId: string, messageId: string) {
    return this.request({
      method: 'DELETE',
      url: `/channels/${channelId}/messages/${messageId}/reactions`
    });
  }
  /**
   * *********
   * 删除表情符号的所有反应
   * *********
   */
  deleteAllreactionforEmoji(channelId: string, messageId: string, emoji: string) {
    return this.request({
      method: 'DELETE',
      url: `/channels/${channelId}/messages/${messageId}/reactions/${emoji}`
    });
  }
  /**
   * *********
   * 编辑消息
   * *********
   */
  editMessage(channelId: string, messageId: string, data?: any) {
    return this.request({
      method: 'PATCH',
      url: `/channels/${channelId}/messages/${messageId}`,
      data
    });
  }
  /**
   * *********
   * 撤回消息
   * *********
   */
  deleteMessage(channelId: string, messageId: string) {
    return this.request({
      method: 'DELETE',
      url: `/channels/${channelId}/messages/${messageId}`
    });
  }
  /**
   * *********
   * 批量删除消息
   * *********
   */
  bulkdeleteMessage(channelId: string) {
    return this.request({
      method: 'post',
      url: `/channels/${channelId}/messages/bulk-delete`
    });
  }

  /**
   * ************
   * 消息频率api
   * **********
   */

  /**
   * ***********
   * 私信api
   * **********
   */

  /**
   * *********
   * 禁言api
   * *******
   */

  /**
   * *******
   * 公告api
   * *******
   */
  /**
   * *********
   * 关注公告频道
   * *********
   */
  followAnnouncementChannel(channelId: string) {
    return this.request({
      method: 'POST',
      url: `/channels/${channelId}/followers`
    });
  }
  /**
   * **********
   * 精华消息api
   * **********
   */

  /**
   * *********
   *获取置顶消息
   * *********
   */
  getPinnedMessages(channelId: string) {
    return this.request({
      method: 'get',
      url: `/channels/${channelId}/pins`
    });
  }

  /**
   * *********
   *置顶消息
   * *********
   */
  pinMessage(channelId: string, messageId: string) {
    return this.request({
      method: 'put',
      url: `/channels/${channelId}/${messageId}`
    });
  }
  /**
   * *********
   *取消置顶消息
   * *********
   */
  deletepinMessage(channelId: string, messageId: string) {
    return this.request({
      method: 'delete',
      url: `/channels/${channelId}/${messageId}`
    });
  }

  /**
   * ********
   * 日程api
   * *******
   */

  /**
   * ***********
   * 表情表态api
   * ***********
   */

  /**
   * *********
   *获取贴纸
   * *********
   */
  getsticker(stickerId: string) {
    return this.request({
      method: 'get',
      url: `/stickers/${stickerId}`
    });
  }
  /**
   * *********
   *列出贴纸包
   * *********
   */
  listStickerPacks() {
    return this.request({
      method: 'get',
      url: '/stickers'
    });
  }
  /**
   * *********
   *列出公会贴纸
   * *********
   */
  listGuildStickers(stickerId: string) {
    return this.request({
      method: 'get',
      url: `/stickers/${stickerId}/stickers`
    });
  }
  /**
   * *********
   *获取公会贴纸
   * *********
   */
  getGuildSticker(guildId: string, stickerId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/stickers/${stickerId}`
    });
  }
  /**
   * *********
   *创建公会贴纸
   * *********
   */
  createGuildSticker(guildId: string) {
    return this.request({
      method: 'post',
      url: `/guilds/${guildId}/stickers`
    });
  }
  /**
   * *********
   *修改公会贴纸
   * *********
   */
  modifyGuildSticker(guildId: string, stickerId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/stickers/${stickerId}`
    });
  }
  /**
   * *********
   *删除公会贴纸
   * *********
   */
  deleteGuildSticker(guildId: string, stickerId: string) {
    return this.request({
      method: 'delete',
      url: `/guilds/${guildId}/stickers/${stickerId}`
    });
  }
  /**
   * *********
   *列出公会表情符号
   * *********
   */
  listGuildEmojis(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/emojis`
    });
  }
  /**
   * *********
   *获取公会表情符号
   * *********
   */
  getGuildEmoji(guildId: string, emojiId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/emojis/${emojiId}`
    });
  }
  /**
   * *********
   *创建公会表情符号
   * *********
   */
  createGuildEmoji(guildId: string) {
    return this.request({
      method: 'post',
      url: `/guilds/${guildId}/emojis`
    });
  }
  /**
   * *********
   *修改公会表情
   * *********
   */
  modifyGuildEmoji(guildId: string, emojiId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/emojis/${emojiId}`
    });
  }
  /**
   * *********
   *删除公会表情符号
   * *********
   */
  deleteGuildEmoji(guildId: string, emojiId: string) {
    return this.request({
      method: 'delete',
      url: `/guilds/${guildId}/emojis/${emojiId}`
    });
  }

  /**
   * ***********
   * 音频api
   * **********
   */

  /**
   * *********
   * 列出语音区域
   * *********
   */
  listVoiceRegions() {
    return this.request({
      method: 'get',
      url: '/voice/regions'
    });
  }

  /**
   * *********
   * 获取频道语音区域
   * *********
   */
  guildsRegions(guildId: string) {
    return this.request({
      method: 'get',
      url: `/guilds/${guildId}/regions`
    });
  }
  /**
   * *********
   * 修改当前用户语音状态
   * *********
   */
  guildsVoiveStatesMe(guildId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/voice-states/@me`
    });
  }
  /**
   * *********
   * 修改用户语音状态
   * *********
   */
  guildsVoiceStatesUpdate(guildId: string, userId: string) {
    return this.request({
      method: 'PATCH',
      url: `/guilds/${guildId}/voice-states/${userId}`
    });
  }

  /**
   * **********
   * 帖子api
   * **********
   */

  /**
   * ********
   * 接口权限api
   * **********
   */

  /**
   * ********
   * 通讯api
   * *********
   */

  gateway(signal?: AbortSignal) {
    return this.request({
      signal,
      method: 'get',
      url: '/gateway'
    }) as Promise<{
      url: string;
    }>;
  }

  /**
   * @param id
   * @param token
   * @param data
   * @returns
   */
  interactionsCallback(
    id: string,
    token: string,
    data: {
      type: number;
      data: any;
    }
  ) {
    // return this.request({
    //   method: 'POST',
    //   url: `/interactions/${id}/${token}/callback`,
    //   data: {
    //     type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
    //     data: {
    //       content: content,
    //       flags: 64 // EPHEMERAL（仅发送者可见）
    //     }
    //   }
    // });
    return this.request({
      method: 'POST',
      url: `/interactions/${id}/${token}/callback`,
      data
    });
  }

  /**
   * 交互回调（仅发送者可见）
   */
  interactionsCallbackEphemeral(id: string, token: string, content: string) {
    return this.request({
      method: 'POST',
      url: `/interactions/${id}/${token}/callback`,
      data: {
        type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
        data: {
          content,
          flags: 64 // EPHEMERAL（仅发送者可见）
        }
      }
    });
  }

  /**
   * 交互回调（发送消息，所有人可见）
   */
  interactionsCallbackMessage(id: string, token: string, messageData: any) {
    return this.request({
      method: 'POST',
      url: `/interactions/${id}/${token}/callback`,
      data: {
        type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
        data: messageData
      }
    });
  }

  /**
   * 交互回调（发送FormData消息，支持图片附件）
   */
  interactionsCallbackForm(id: string, token: string, formData: any) {
    return this.request({
      method: 'POST',
      url: `/interactions/${id}/${token}/callback`,
      data: formData,
      headers: {
        'Content-Type': 'multipart/form-data'
      }
    });
  }

  /**
   * 交互延迟回调（先告知用户正在处理）
   */
  interactionsDeferred(id: string, token: string) {
    return this.request({
      method: 'POST',
      url: `/interactions/${id}/${token}/callback`,
      data: {
        type: 5 // DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE
      }
    });
  }

  /**
   * 交互回调（弹出 Modal）
   * modalData: { custom_id, title, components: [...] }
   */
  interactionsCallbackModal(id: string, token: string, modalData: any) {
    return this.request({
      method: 'POST',
      url: `/interactions/${id}/${token}/callback`,
      data: {
        type: 9, // MODAL
        data: modalData
      }
    });
  }

  /**
   * 交互后续消息（用于已回调后追加消息）
   */
  interactionsFollowup(applicationId: string, token: string, messageData: any) {
    return this.request({
      method: 'POST',
      url: `/webhooks/${applicationId}/${token}`,
      data: messageData
    });
  }

  /**
   * 交互后续消息（FormData，支持图片附件）
   */
  interactionsFollowupForm(applicationId: string, token: string, formData: any) {
    return this.request({
      method: 'POST',
      url: `/webhooks/${applicationId}/${token}`,
      data: formData,
      headers: {
        'Content-Type': 'multipart/form-data'
      }
    });
  }

  /**
   * ************
   * 应用命令api
   * ***********
   */

  /**
   * *********
   * 获取全局应用命令列表
   * *********
   */
  getGlobalApplicationCommands(applicationId: string, params?: { with_localizations?: boolean }) {
    return this.request({
      method: 'GET',
      url: `/applications/${applicationId}/commands`,
      params
    });
  }
  /**
   * *********
   * 创建全局应用命令
   * *********
   */
  createGlobalApplicationCommand(applicationId: string, data: any) {
    return this.request({
      method: 'POST',
      url: `/applications/${applicationId}/commands`,
      data
    });
  }
  /**
   * *********
   * 获取单个全局应用命令
   * *********
   */
  getGlobalApplicationCommand(applicationId: string, commandId: string) {
    return this.request({
      method: 'GET',
      url: `/applications/${applicationId}/commands/${commandId}`
    });
  }
  /**
   * *********
   * 编辑全局应用命令
   * *********
   */
  editGlobalApplicationCommand(applicationId: string, commandId: string, data: any) {
    return this.request({
      method: 'PATCH',
      url: `/applications/${applicationId}/commands/${commandId}`,
      data
    });
  }
  /**
   * *********
   * 删除全局应用命令
   * *********
   */
  deleteGlobalApplicationCommand(applicationId: string, commandId: string) {
    return this.request({
      method: 'DELETE',
      url: `/applications/${applicationId}/commands/${commandId}`
    });
  }
  /**
   * *********
   * 批量覆盖全局应用命令
   * *********
   */
  bulkOverwriteGlobalApplicationCommands(applicationId: string, data: any[]) {
    return this.request({
      method: 'PUT',
      url: `/applications/${applicationId}/commands`,
      data
    });
  }
  /**
   * *********
   * 获取公会应用命令列表
   * *********
   */
  getGuildApplicationCommands(applicationId: string, guildId: string, params?: { with_localizations?: boolean }) {
    return this.request({
      method: 'GET',
      url: `/applications/${applicationId}/guilds/${guildId}/commands`,
      params
    });
  }
  /**
   * *********
   * 创建公会应用命令
   * *********
   */
  createGuildApplicationCommand(applicationId: string, guildId: string, data: any) {
    return this.request({
      method: 'POST',
      url: `/applications/${applicationId}/guilds/${guildId}/commands`,
      data
    });
  }
  /**
   * *********
   * 获取单个公会应用命令
   * *********
   */
  getGuildApplicationCommand(applicationId: string, guildId: string, commandId: string) {
    return this.request({
      method: 'GET',
      url: `/applications/${applicationId}/guilds/${guildId}/commands/${commandId}`
    });
  }
  /**
   * *********
   * 编辑公会应用命令
   * *********
   */
  editGuildApplicationCommand(applicationId: string, guildId: string, commandId: string, data: any) {
    return this.request({
      method: 'PATCH',
      url: `/applications/${applicationId}/guilds/${guildId}/commands/${commandId}`,
      data
    });
  }
  /**
   * *********
   * 删除公会应用命令
   * *********
   */
  deleteGuildApplicationCommand(applicationId: string, guildId: string, commandId: string) {
    return this.request({
      method: 'DELETE',
      url: `/applications/${applicationId}/guilds/${guildId}/commands/${commandId}`
    });
  }
  /**
   * *********
   * 批量覆盖公会应用命令
   * *********
   */
  bulkOverwriteGuildApplicationCommands(applicationId: string, guildId: string, data: any[]) {
    return this.request({
      method: 'PUT',
      url: `/applications/${applicationId}/guilds/${guildId}/commands`,
      data
    });
  }
  /**
   * *********
   * 获取公会应用命令权限列表
   * *********
   */
  getGuildApplicationCommandPermissions(applicationId: string, guildId: string) {
    return this.request({
      method: 'GET',
      url: `/applications/${applicationId}/guilds/${guildId}/commands/permissions`
    });
  }
  /**
   * *********
   * 获取应用命令权限
   * *********
   */
  getApplicationCommandPermissions(applicationId: string, guildId: string, commandId: string) {
    return this.request({
      method: 'GET',
      url: `/applications/${applicationId}/guilds/${guildId}/commands/${commandId}/permissions`
    });
  }
  /**
   * *********
   * 编辑应用命令权限
   * *********
   */
  editApplicationCommandPermissions(applicationId: string, guildId: string, commandId: string, data: any) {
    return this.request({
      method: 'PUT',
      url: `/applications/${applicationId}/guilds/${guildId}/commands/${commandId}/permissions`,
      data
    });
  }
}
