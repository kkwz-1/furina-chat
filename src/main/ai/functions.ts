export const FUNCTION_DEFINITIONS = [
  {
    type: 'function' as const,
    function: {
      name: 'web_search',
      description:
        '搜寻信息——这是我在枫丹五百年间最擅长的事情之一。想知道什么就尽管问，我来查。新闻、资料、最新消息——只要存在就应该能被找到。搜不到的话，换个角度再来一次就是了。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              '要查的关键词。找最近的事情记得带上日期——信息的新鲜度很重要，就像歌剧院的节目单，去年的和今年的可是天壤之别。',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'fetch_webpage',
      description:
        '阅览网页的原文——二手信息总是比不上一手原文。有些网页加载不出来内容，这很正常，换一个便是。优雅的人从不纠结于一道打不开的门。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '要阅览的网址',
          },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'open_webpage',
      description:
        '为旅行者打开一个网页——在系统浏览器中显示。想看什么说一声就好，举手之劳。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '要打开的网址' },
        },
        required: ['url'],
      },
    },
  },
]
