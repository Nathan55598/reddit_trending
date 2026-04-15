require('dotenv').config()
const express = require('express')
const OpenAI = require('openai')

const app = express()
const PORT = 3000

const client = new OpenAI({
  baseURL: 'https://models.inference.ai.azure.com',
  apiKey: process.env.GITHUB_TOKEN
})

app.use(express.static('public'))

// fetch only top 3 comments, no replies
async function fetchTopComments(permalink) {
  try {
    const res = await fetch(
      `https://www.reddit.com${permalink}.json?limit=3&depth=1`,
      { headers: { 'User-Agent': 'reddit_trending/1.0' } }
    )
    const data = await res.json()
    return data[1].data.children
      .filter(c => c.kind === 't1' && c.data.body)
      .slice(0, 3)
      .map(c => c.data.body.slice(0, 200))
  } catch {
    return []
  }
}

app.get('/api/subreddit/:name', async (req, res) => {
  const { name } = req.params
  const { time = 'day', sort = 'top' } = req.query

  try {
    // fetch posts
    const response = await fetch(
      `https://www.reddit.com/r/${name}/${sort}.json?limit=5&t=${time}`,
      { headers: { 'User-Agent': 'reddit_trending/1.0' } }
    )
    const data = await response.json()

    const posts = data.data.children.map((child, index) => ({
      rank: index + 1,
      title: child.data.title,
      author: child.data.author,
      score: child.data.score,
      comments: child.data.num_comments,
      upvote_ratio: child.data.upvote_ratio,
      flair: child.data.link_flair_text,
      url: `https://reddit.com${child.data.permalink}`,
      permalink: child.data.permalink,
      selftext: child.data.selftext?.slice(0, 200) || ''
    }))

    // fetch all comments in parallel
    const allComments = await Promise.all(
      posts.map(p => fetchTopComments(p.permalink))
    )

    // build one prompt for all 5 posts
    const promptContent = posts.map((post, i) => {
      const comments = allComments[i]
      const commentText = comments.length > 0
        ? comments.map((c, ci) => `  - Bình luận ${ci + 1}: ${c}`).join('\n')
        : '  (không có bình luận)'

      return `BÀI ${post.rank}: "${post.title}"
${post.selftext ? `Nội dung OP: ${post.selftext}` : '(chỉ có tiêu đề)'}
Top bình luận:
${commentText}`
    }).join('\n---\n')

    // single AI call
    const message = await client.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        {
          role: 'system',
          content: `Bạn là trợ lý tóm tắt bài viết Reddit bằng tiếng Việt. Hãy ngắn gọn và tự nhiên.
Với mỗi bài viết hãy viết:
1. op_summary: Tóm tắt nội dung bài viết gốc trong 1 câu
2. discussion_summary: Tóm tắt nội dung các bình luận trong 1-2 câu ngắn, nêu ý kiến chính của mọi người

Trả lời ĐÚNG định dạng JSON sau, không thêm gì khác:
{
  "summaries": [
    {
      "rank": 1,
      "op_summary": "...",
      "discussion_summary": "..."
    }
  ]
}`
        },
        {
          role: 'user',
          content: promptContent
        }
      ],
      max_tokens: 800
    })

    // parse response
    let summaries = []
    try {
      const raw = message.choices[0].message.content
      const clean = raw.replace(/```json|```/g, '').trim()
      summaries = JSON.parse(clean).summaries
    } catch {
      summaries = posts.map(p => ({
        rank: p.rank,
        op_summary: 'Không thể tóm tắt.',
        discussion_summary: 'Không thể tóm tắt.'
      }))
    }

    const postsWithSummary = posts.map((post, i) => ({
      ...post,
      op_summary: summaries[i]?.op_summary || '',
      discussion_summary: summaries[i]?.discussion_summary || ''
    }))

    res.json({ subreddit: name, posts: postsWithSummary })

  } catch (error) {
    console.error(error)
    res.status(500).json({ error: 'Failed to fetch posts' })
  }
})

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`)
})