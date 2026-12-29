import type { AxiosInstance, AxiosRequestConfig } from 'axios';

let sequence = 0;

// Inspect the serialized body without logging credentials, message text or arbitrary button payloads.
export function debugSend(service: AxiosInstance, options: AxiosRequestConfig) {
  if (process.env.QQBOT_DEBUG_SEND !== '1' || options.method?.toLowerCase() !== 'post') {
    return;
  }
  const match = options.url?.match(/^\/v2\/(groups|users)\/[^/?]+\/messages$/);

  if (!match) {
    return;
  }

  const tag = `[QQ发送 #${++sequence}] /v2/${match[1]}/***/messages`;
  const transforms = options.transformRequest ?? service.defaults.transformRequest ?? [];
  const inspect = (data: any) => {
    try {
      const body = typeof data === 'string' ? JSON.parse(data) : data;
      const rows = body.keyboard?.content?.rows;
      const name = (v: unknown) => (typeof v === 'string' && /^\/?[\u4e00-\u9fff]{1,14}(?:[23]|[23]?帮助|ck帮助)?$/.test(v) ? v : '[隐藏]');
      const keyboard = body.keyboard
        ? {
            template: Boolean(body.keyboard.id),
            content: {
              rows: rows?.map((row: any) => ({
                buttons: row.buttons.map(({ id, render_data: render, action }: any) => ({
                  id: /^\d{1,4}$/.test(id) ? id : '[隐藏]',
                  render_data: { label: name(render?.label), visited_label: name(render?.visited_label), style: render?.style },
                  action: {
                    type: action?.type,
                    permission: { type: action?.permission?.type },
                    data: name(action?.data),
                    enter: action?.enter,
                    reply: action?.reply,
                    anchor: action?.anchor,
                    at_bot_show_channel_list: action?.at_bot_show_channel_list
                  }
                }))
              }))
            }
          }
        : null;

      console.info(
        tag,
        '请求',
        JSON.stringify(
          {
            msg_type: body.msg_type,
            msg_seq: body.msg_seq,
            has_msg_id: Boolean(body.msg_id),
            has_content: Boolean(body.content),
            has_markdown: Boolean(body.markdown),
            media: body.media ? { file_info: body.media.file_info ? '[已隐藏]' : null } : null,
            rows: rows?.length ?? 0,
            buttons: rows?.reduce((n: number, row: any) => n + row.buttons.length, 0) ?? 0,
            keyboard
          },
          null,
          2
        )
      );
    } catch {
      console.info(tag, '无法解析请求，已省略正文');
    }

    return data;
  };
  const report = (response: any, error?: any) => {
    const data = response?.data;
    const code = data?.err_code ?? data?.code ?? error?.code;
    const trace = response?.headers?.['x-tps-trace-id'] ?? response?.headers?.['x-trace-id'];

    console.info(
      tag,
      '响应',
      JSON.stringify({
        status: response?.status ?? null,
        code: /^[\w-]{1,64}$/.test(String(code ?? '')) ? code : null,
        has_message_id: Boolean(data?.id),
        trace: /^[\w-]{1,100}$/.test(String(trace ?? '')) ? trace : null
      })
    );
  };

  return { options: { ...options, transformRequest: [...(Array.isArray(transforms) ? transforms : [transforms]), inspect] }, report };
}
