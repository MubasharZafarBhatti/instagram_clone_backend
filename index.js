require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const cors = require('cors');
const multer = require('multer');
const { issue, authenticate, privatePath } = require('./sessions');
const cloudinary = require('cloudinary').v2;


cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const User = require('./models/User');
const Post = require('./models/Post');
const Chat = require('./models/Chat');
const Message = require('./models/Message');
const Story = require('./models/Story');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (req.body && (Array.isArray(req.body) || Object.values(req.body).some(value => typeof value !== 'string'))) {
    return res.status(400).json({ error: 'Expected text fields.' });
  }
  next();
});

// =======================
// Media uploads
// =======================


const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

const storage = {
  _handleFile(req, file, done) {
    const folder = { profileImage: 'profiles', storyMedia: 'stories', media: 'posts' }[file.fieldname];
    const type = file.mimetype.startsWith('video/') ? 'video' : 'image';
    let finished = false;
    function finish(err, value) {
      if (finished) return;
      finished = true;
      done(err, value);
    }
    const stream = cloudinary.uploader.upload_stream({
      folder: 'instagram_clone/' + folder,
      resource_type: type,
      allowed_formats: type === 'image' ? ['jpg', 'png', 'webp'] : ['mp4', 'mov', 'webm'],
    }, (err, result) => {
      if (err || !result?.secure_url) return finish(new Error('Upload failed.'));
      finish(null, { path: result.secure_url, publicId: result.public_id, resourceType: type });
    });
    stream.once('error', () => finish(new Error('Upload failed.')));
    file.stream.once('limit', () => {
      stream.destroy();
      finish(new Error('Upload exceeds size limit.'));
    });
    file.stream.pipe(stream);
  },
  _removeFile(req, file, done) {
    cloudinary.uploader.destroy(file.publicId, { resource_type: file.resourceType }, done);
  },
};

const fileFilter = (req, file, cb) => {
  const allowedImageTypes = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
  ];

  const allowedVideoTypes = [
    'video/mp4',
    'video/mov',
    'video/quicktime',
    'video/webm',
  ];

  if ([...allowedImageTypes, ...allowedVideoTypes].includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only image and video files are allowed.'), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    files: 1, fields: 8, fieldSize: 16384,
    fileSize: 25 * 1024 * 1024,
  },
});

async function getPopulatedUser(userId) {
  if (!isValidObjectId(userId)) return null;

  return User.findById(userId)
    .select('-password -email')
    .populate('followers', 'username bio profileImageUrl followers following')
    .populate('following', 'username bio profileImageUrl followers following');
}

async function getPopulatedPost(postId) {
  if (!isValidObjectId(postId)) return null;

  return Post.findById(postId)
    .populate('user', 'username bio profileImageUrl')
    .populate('likes', 'username bio profileImageUrl')
    .populate('comments.user', 'username bio profileImageUrl');
}

async function getPopulatedStory(storyId) {
  if (!isValidObjectId(storyId)) return null;

  return Story.findById(storyId)
    .populate('user', 'username bio profileImageUrl')
    .populate('viewers.user', 'username bio profileImageUrl');
}

async function getPopulatedMessage(messageId) {
  if (!isValidObjectId(messageId)) return null;

  return Message.findById(messageId)
    .populate('sender', 'username profileImageUrl')
    .populate('receiver', 'username profileImageUrl')
    .populate({
      path: 'sharedPost',
      populate: [
        {
          path: 'user',
          select: 'username bio profileImageUrl',
        },
        {
          path: 'likes',
          select: 'username bio profileImageUrl',
        },
        {
          path: 'comments.user',
          select: 'username bio profileImageUrl',
        },
      ],
    });
}

function formatChat(chat, currentUserId) {
  const chatObj = chat.toObject ? chat.toObject() : chat;

  const otherUser = chatObj.participants.find(
    (user) => user._id.toString() !== currentUserId.toString()
  );

  return {
    ...chatObj,
    otherUser,
  };
}

async function findOrCreateChat(currentUserId, targetUserId) {
  let chat = await Chat.findOne({
    participants: {
      $all: [currentUserId, targetUserId],
      $size: 2,
    },
  }).populate('participants', 'username bio profileImageUrl followers following');

  if (!chat) {
    chat = await Chat.create({
      participants: [currentUserId, targetUserId],
      lastMessage: '',
      lastMessageAt: null,
    });

    chat = await Chat.findById(chat._id).populate(
      'participants',
      'username bio profileImageUrl followers following'
    );
  }

  return chat;
}

// =======================
// AUTH ROUTES
// =======================

// REGISTER
app.post('/api/users/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;

    if (!username?.trim() || !email?.trim() || !password) {
      return res.status(400).json({ error: 'All fields are required.' });
    }

    if (Buffer.byteLength(password) > 72) {
      return res.status(400).json({ error: 'Password exceeds 72 bytes.' });
    }
    const userExists = await User.findOne({
      $or: [{ email: email.toLowerCase() }, { username }],
    });

    if (userExists) {
      return res.status(400).json({ error: 'Username or Email already taken.' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const newUser = new User({
      username,
      email: email.toLowerCase(),
      password: hashedPassword,
      bio: '',
      profileImageUrl: '',
      followers: [],
      following: [],
    });

    await newUser.save();

    const user = await getPopulatedUser(newUser._id);

    res.status(201).json({
      token: issue(user._id),
      message: 'Account created successfully!',
      user: {
        ...user.toObject(),
        email: newUser.email,
        id: user._id,
      },
    });
  } catch (error) {
    console.error('Register error:');
    res.status(500).json({ error: 'Server error during registration.' });
  }
});

// LOGIN
app.post('/api/users/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) return res.status(400).json({ error: 'Missing login details.' });
    const existingUser = await User.findOne({
      email: email.toLowerCase(),
    });

    if (!existingUser) {
      return res.status(400).json({ error: 'Invalid Email or Password.' });
    }

    const isMatch = await bcrypt.compare(password, existingUser.password);

    if (!isMatch) {
      return res.status(400).json({ error: 'Invalid Email or Password.' });
    }

    const user = await getPopulatedUser(existingUser._id);

    res.status(200).json({
      token: issue(user._id),
      message: 'Login successful!',
      user: {
        ...user.toObject(),
        email: existingUser.email,
        id: user._id,
      },
    });
  } catch (error) {
    console.error('Login error:');
    res.status(500).json({ error: 'Server error during login.' });
  }
});

// =======================
// USER ROUTES
// =======================

// SEARCH USERS
app.use('/api', authenticate);
app.post('/api/users/logout', (req, res) => {
  req.revoke();
  res.sendStatus(204);
});

app.get('/api/users/search', async (req, res) => {
  try {
    const query = (req.query.query || '').trim();
    const currentUserId = req.actor;

    if (!query) return res.json([]);

    const filter = {
      username: {
        $regex: query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        $options: 'i',
      },
    };

    if (currentUserId && isValidObjectId(currentUserId)) {
      filter._id = { $ne: currentUserId };
    }

    const users = await User.find(filter)
      .select('-password -email')
      .populate('followers', 'username bio profileImageUrl followers following')
      .populate('following', 'username bio profileImageUrl followers following');

    res.json(users);
  } catch (error) {
    console.error('Search error:');
    res.status(500).json({ error: 'Server error during search.' });
  }
});

// GET USER BY ID
app.get('/api/users/:id', async (req, res) => {
  try {
    const userId = req.params.id;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({ error: 'Invalid user id.' });
    }

    const user = await getPopulatedUser(userId);

    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    res.json({
      ...user.toObject(),
      id: user._id,
    });
  } catch (error) {
    console.error('Get user error:');
    res.status(500).json({ error: 'Server error while fetching user.' });
  }
});

// UPDATE PROFILE WITH OPTIONAL PROFILE IMAGE
app.put('/api/users/update-profile', upload.single('profileImage'), async (req, res) => {
  try {
    const userId = req.actor;
    const { username, bio } = req.body;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    const updateData = {
      username,
      bio,
    };

    if (req.file) {
      updateData.profileImageUrl = req.file.path;
    }

    const updatedUser = await User.findByIdAndUpdate(userId, updateData, {
      returnDocument: 'after',
      runValidators: true,
    })
      .select('-password -email')
      .populate('followers', 'username bio profileImageUrl followers following')
      .populate('following', 'username bio profileImageUrl followers following');

    if (!updatedUser) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    res.json({
      success: true,
      user: {
        ...updatedUser.toObject(),
        id: updatedUser._id,
      },
    });
  } catch (error) {
    console.error('Update profile error:');
    res.status(500).json({
      success: false,
      error: 'Profile modification error.',
    });
  }
});

// FOLLOW / UNFOLLOW
app.post('/api/users/follow', async (req, res) => {
  try {
    const currentUserId = req.actor;
    const { targetUserId } = req.body;

    if (!isValidObjectId(currentUserId) || !isValidObjectId(targetUserId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    if (currentUserId === targetUserId) {
      return res.status(400).json({
        success: false,
        error: 'You cannot follow yourself.',
      });
    }

    const currentUser = await User.findById(currentUserId);
    const targetUser = await User.findById(targetUserId);

    if (!currentUser || !targetUser) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    const isFollowing = currentUser.following.some(
      (id) => id.toString() === targetUserId
    );

    if (isFollowing) {
      currentUser.following.pull(targetUserId);
      targetUser.followers.pull(currentUserId);
    } else {
      currentUser.following.addToSet(targetUserId);
      targetUser.followers.addToSet(currentUserId);
    }

    await currentUser.save();
    await targetUser.save();

    const freshCurrentUser = await getPopulatedUser(currentUserId);
    const freshTargetUser = await getPopulatedUser(targetUserId);

    res.json({
      success: true,
      isFollowing: !isFollowing,
      currentUser: {
        ...freshCurrentUser.toObject(),
        id: freshCurrentUser._id,
      },
      targetUser: {
        ...freshTargetUser.toObject(),
        id: freshTargetUser._id,
      },
    });
  } catch (error) {
    console.error('Follow error:');
    res.status(500).json({
      success: false,
      error: 'Follow action failed.',
    });
  }
});

// =======================
// POST ROUTES
// =======================

// UPLOAD POST IMAGE OR VIDEO
app.post('/api/posts/upload', upload.single('media'), async (req, res) => {
  try {
    const userId = req.actor;
    const { caption, mediaType } = req.body;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: 'Please upload an image or video.',
      });
    }

    const userExists = await User.findById(userId);

    if (!userExists) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    let finalMediaType = mediaType;

    if (!finalMediaType) {
      finalMediaType = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
    }

    if (!['image', 'video'].includes(finalMediaType)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid media type.',
      });
    }

    const newPost = await Post.create({
      user: userId,
      caption: caption || '',
      mediaUrl: req.file.path,
      mediaType: finalMediaType,
      likes: [],
      views: [],
      comments: [],
    });

    const populatedPost = await getPopulatedPost(newPost._id);

    res.status(201).json({
      success: true,
      post: populatedPost,
    });
  } catch (error) {
    console.error('Upload post error:');
    res.status(500).json({
      success: false,
      error: 'Post upload failed.',
    });
  }
});

// HOME FEED - ALL MEDIA
app.get('/api/posts/feed', async (req, res) => {
  try {
    const posts = await Post.find({})
      .sort({ createdAt: -1 })
      .populate('user', 'username bio profileImageUrl')
      .populate('likes', 'username bio profileImageUrl')
      .populate('comments.user', 'username bio profileImageUrl');

    res.json(posts);
  } catch (error) {
    console.error('Feed error:');
    res.json([]);
  }
});

// REELS - ONLY VIDEOS
app.get('/api/posts/reels', async (req, res) => {
  try {
    const reels = await Post.find({ mediaType: 'video' })
      .sort({ createdAt: -1 })
      .populate('user', 'username bio profileImageUrl')
      .populate('likes', 'username bio profileImageUrl')
      .populate('comments.user', 'username bio profileImageUrl');

    res.json(reels);
  } catch (error) {
    console.error('Reels error:');
    res.json([]);
  }
});

// GET POSTS OF ONE USER
app.get('/api/posts/user/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({ error: 'Invalid user id.' });
    }

    const posts = await Post.find({ user: userId })
      .sort({ createdAt: -1 })
      .populate('user', 'username bio profileImageUrl')
      .populate('likes', 'username bio profileImageUrl')
      .populate('comments.user', 'username bio profileImageUrl');

    res.json(posts);
  } catch (error) {
    console.error('User posts error:');
    res.json([]);
  }
});

// LIKE / UNLIKE POST OR REEL
app.post('/api/posts/:postId/like', async (req, res) => {
  try {
    const { postId } = req.params;
    const userId = req.actor;

    if (!isValidObjectId(postId) || !isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid post id or user id.',
      });
    }

    const post = await Post.findById(postId);

    if (!post) {
      return res.status(404).json({
        success: false,
        error: 'Post not found.',
      });
    }

    const alreadyLiked = post.likes.some(
      (id) => id.toString() === userId
    );

    if (alreadyLiked) {
      post.likes.pull(userId);
    } else {
      post.likes.addToSet(userId);
    }

    await post.save();

    const populatedPost = await getPopulatedPost(postId);

    res.json({
      success: true,
      isLiked: !alreadyLiked,
      post: populatedPost,
    });
  } catch (error) {
    console.error('Like error:');
    res.status(500).json({
      success: false,
      error: 'Like action failed.',
    });
  }
});

// ADD COMMENT TO POST OR REEL
app.post('/api/posts/:postId/comment', async (req, res) => {
  try {
    const { postId } = req.params;
    const userId = req.actor;
    const { text } = req.body;

    if (!isValidObjectId(postId) || !isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid post id or user id.',
      });
    }

    if (!text || !text.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Comment cannot be empty.',
      });
    }

    const post = await Post.findById(postId);

    if (!post) {
      return res.status(404).json({
        success: false,
        error: 'Post not found.',
      });
    }

    post.comments.push({
      user: userId,
      text: text.trim(),
      createdAt: new Date(),
    });

    await post.save();

    const populatedPost = await getPopulatedPost(postId);

    res.json({
      success: true,
      post: populatedPost,
    });
  } catch (error) {
    console.error('Comment error:');
    res.status(500).json({
      success: false,
      error: 'Could not add comment.',
    });
  }
});

// GET ONE POST
app.get('/api/posts/:postId', async (req, res) => {
  try {
    const { postId } = req.params;

    if (!isValidObjectId(postId)) {
      return res.status(400).json({
        error: 'Invalid post id.',
      });
    }

    const post = await getPopulatedPost(postId);

    if (!post) {
      return res.status(404).json({
        error: 'Post not found.',
      });
    }

    res.json(post);
  } catch (error) {
    console.error('Get post error:');
    res.status(500).json({
      error: 'Could not fetch post.',
    });
  }
});

// =======================
// STORY ROUTES
// =======================

// UPLOAD STORY IMAGE OR VIDEO
app.post('/api/stories/upload', upload.single('storyMedia'), async (req, res) => {
  try {
    const userId = req.actor;
    const { mediaType } = req.body;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: 'Please upload a story image or video.',
      });
    }

    const userExists = await User.findById(userId);

    if (!userExists) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    let finalMediaType = mediaType;

    if (!finalMediaType) {
      finalMediaType = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
    }

    if (!['image', 'video'].includes(finalMediaType)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid story media type.',
      });
    }

    const newStory = await Story.create({
      user: userId,
      mediaUrl: req.file.path,
      mediaType: finalMediaType,
      viewers: [],
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    const populatedStory = await getPopulatedStory(newStory._id);

    res.status(201).json({
      success: true,
      story: populatedStory?.toObject({ transform: (_, value) => { delete value.viewers; return value; } }),
    });
  } catch (error) {
    console.error('Upload story error:');
    res.status(500).json({
      success: false,
      error: 'Story upload failed.',
    });
  }
});

// GET STORIES FEED OF CURRENT USER + FOLLOWING USERS
app.get('/api/stories/feed/:userId', privatePath, async (req, res) => {
  try {
    const { userId } = req.params;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        error: 'Invalid user id.',
      });
    }

    const currentUser = await User.findById(userId).select('following');

    if (!currentUser) {
      return res.status(404).json({
        error: 'User not found.',
      });
    }

    const allowedUserIds = [
      currentUser._id,
      ...currentUser.following,
    ];

    const stories = await Story.find({
      user: { $in: allowedUserIds },
      expiresAt: { $gt: new Date() },
    })
      .sort({ createdAt: 1 })
      .populate('user', 'username bio profileImageUrl')
      .populate('viewers.user', 'username bio profileImageUrl');

    const groupedStoriesMap = new Map();

    stories.forEach((story) => {
      const storyObj = story.toObject();
      const ownerId = storyObj.user._id.toString();
      if (ownerId !== req.actor) delete storyObj.viewers;

      if (!groupedStoriesMap.has(ownerId)) {
        groupedStoriesMap.set(ownerId, {
          user: storyObj.user,
          stories: [],
        });
      }

      groupedStoriesMap.get(ownerId).stories.push(storyObj);
    });

    res.json(Array.from(groupedStoriesMap.values()));
  } catch (error) {
    console.error('Story feed error:');
    res.json([]);
  }
});

// GET STORIES OF ONE USER
app.get('/api/stories/user/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        error: 'Invalid user id.',
      });
    }

    const stories = await Story.find({
      user: userId,
      expiresAt: { $gt: new Date() },
    })
      .sort({ createdAt: 1 })
      .populate('user', 'username bio profileImageUrl')
      .populate('viewers.user', 'username bio profileImageUrl');

    res.json(stories.map(story => {
      const item = story.toObject();
      if (String(item.user?._id) !== req.actor) delete item.viewers;
      return item;
    }));
  } catch (error) {
    console.error('User stories error:');
    res.json([]);
  }
});

// MARK STORY AS VIEWED
app.post('/api/stories/:storyId/view', async (req, res) => {
  try {
    const { storyId } = req.params;
    const userId = req.actor;

    if (!isValidObjectId(storyId) || !isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid story id or user id.',
      });
    }

    const story = await Story.findById(storyId);

    if (!story) {
      return res.status(404).json({
        success: false,
        error: 'Story not found.',
      });
    }

    const alreadyViewed = story.viewers.some(
      (viewer) => viewer.user.toString() === userId
    );

    if (!alreadyViewed) {
      story.viewers.push({
        user: userId,
        viewedAt: new Date(),
      });

      await story.save();
    }

    const populatedStory = await getPopulatedStory(storyId);

    res.json({
      success: true,
      story: populatedStory?.toObject({ transform: (_, value) => { delete value.viewers; return value; } }),
    });
  } catch (error) {
    console.error('Story view error:');
    res.status(500).json({
      success: false,
      error: 'Could not mark story as viewed.',
    });
  }
});

// GET STORY VIEWERS
app.get('/api/stories/:storyId/viewers', async (req, res) => {
  try {
    const { storyId } = req.params;

    if (!isValidObjectId(storyId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid story id.',
      });
    }

    const story = await getPopulatedStory(storyId);

    if (!story) {
      return res.status(404).json({
        success: false,
        error: 'Story not found.',
      });
    }

    if (String(story.user?._id) !== req.actor) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    res.json({
      success: true,
      viewers: story.viewers,
    });
  } catch (error) {
    console.error('Story viewers error:');
    res.status(500).json({
      success: false,
      error: 'Could not fetch story viewers.',
    });
  }
});

// DELETE OWN STORY
app.delete('/api/stories/:storyId', async (req, res) => {
  try {
    const { storyId } = req.params;
    const userId = req.actor;

    if (!isValidObjectId(storyId) || !isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid story id or user id.',
      });
    }

    const story = await Story.findById(storyId);

    if (!story) {
      return res.status(404).json({
        success: false,
        error: 'Story not found.',
      });
    }

    if (story.user.toString() !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can delete only your own story.',
      });
    }

    await Story.findByIdAndDelete(storyId);

    res.json({
      success: true,
      message: 'Story deleted successfully.',
    });
  } catch (error) {
    console.error('Delete story error:');
    res.status(500).json({
      success: false,
      error: 'Could not delete story.',
    });
  }
});

// =======================
// CHAT + MESSAGE ROUTES
// =======================

// START OR OPEN CHAT
app.post('/api/chats/start', async (req, res) => {
  try {
    const currentUserId = req.actor;
    const { targetUserId } = req.body;

    if (!isValidObjectId(currentUserId) || !isValidObjectId(targetUserId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    if (currentUserId === targetUserId) {
      return res.status(400).json({
        success: false,
        error: 'You cannot message yourself.',
      });
    }

    const currentUser = await User.findById(currentUserId);
    const targetUser = await User.findById(targetUserId);

    if (!currentUser || !targetUser) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    const chat = await findOrCreateChat(currentUserId, targetUserId);

    res.json({
      success: true,
      chat: formatChat(chat, currentUserId),
    });
  } catch (error) {
    console.error('Start chat error:');
    res.status(500).json({
      success: false,
      error: 'Could not start chat.',
    });
  }
});

// GET ALL CHATS OF A USER
app.get('/api/chats/:currentUserId', privatePath, async (req, res) => {
  try {
    const { currentUserId } = req.params;

    if (!isValidObjectId(currentUserId)) {
      return res.status(400).json({
        error: 'Invalid user id.',
      });
    }

    const chats = await Chat.find({
      participants: currentUserId,
    })
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .populate('participants', 'username bio profileImageUrl followers following');

    const formattedChats = chats.map((chat) => formatChat(chat, currentUserId));

    res.json(formattedChats);
  } catch (error) {
    console.error('Get chats error:');
    res.status(500).json({
      error: 'Could not fetch chats.',
    });
  }
});

app.get('/api/messages/:chatId', async (req, res) => {
  try {
    const { chatId } = req.params;

    if (!isValidObjectId(chatId)) {
      return res.status(400).json({
        error: 'Invalid chat id.',
      });
    }

    if (!await Chat.exists({ _id: chatId, participants: req.actor })) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const messages = await Message.find({
      chat: chatId,
    })
      .sort({ createdAt: 1 })
      .populate('sender', 'username profileImageUrl')
      .populate('receiver', 'username profileImageUrl')
      .populate({
        path: 'sharedPost',
        populate: [
          {
            path: 'user',
            select: 'username bio profileImageUrl',
          },
          {
            path: 'likes',
            select: 'username bio profileImageUrl',
          },
          {
            path: 'comments.user',
            select: 'username bio profileImageUrl',
          },
        ],
      });

    res.json(messages);
  } catch (error) {
    console.error('Get messages error:');
    res.status(500).json({
      error: 'Could not fetch messages.',
    });
  }
});

// SEND TEXT MESSAGE
app.post('/api/messages/send', async (req, res) => {
  try {
    const senderId = req.actor;
    const { chatId, text } = req.body;

    if (!isValidObjectId(chatId) || !isValidObjectId(senderId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid chat id or sender id.',
      });
    }

    if (typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Message cannot be empty.',
      });
    }

    const chat = await Chat.findById(chatId);

    if (!chat) {
      return res.status(404).json({
        success: false,
        error: 'Chat not found.',
      });
    }

    const isParticipant = chat.participants.some(
      (id) => id.toString() === senderId
    );

    if (!isParticipant) {
      return res.status(403).json({
        success: false,
        error: 'You are not part of this chat.',
      });
    }

    const receiverId = chat.participants.find(
      (id) => id.toString() !== senderId
    );

    const message = await Message.create({
      chat: chatId,
      sender: senderId,
      receiver: receiverId,
      messageType: 'text',
      text: text.trim(),
      sharedPost: null,
    });

    await Chat.findByIdAndUpdate(chatId, {
      lastMessage: text.trim(),
      lastMessageAt: new Date(),
    });

    const populatedMessage = await getPopulatedMessage(message._id);

    res.json({
      success: true,
      message: populatedMessage,
    });
  } catch (error) {
    console.error('Send message error:');
    res.status(500).json({
      success: false,
      error: 'Could not send message.',
    });
  }
});

// SEND POST TO A FRIEND CHAT
app.post('/api/messages/send-post', async (req, res) => {
  try {
    const senderId = req.actor;
    const { receiverId, postId } = req.body;

    if (
      !isValidObjectId(senderId) ||
      !isValidObjectId(receiverId) ||
      !isValidObjectId(postId)
    ) {
      return res.status(400).json({
        success: false,
        error: 'Invalid sender id, receiver id, or post id.',
      });
    }

    if (senderId === receiverId) {
      return res.status(400).json({
        success: false,
        error: 'You cannot send a post to yourself.',
      });
    }

    const sender = await User.findById(senderId);
    const receiver = await User.findById(receiverId);
    const post = await Post.findById(postId);

    if (!sender || !receiver || !post) {
      return res.status(404).json({
        success: false,
        error: 'Sender, receiver, or post not found.',
      });
    }

    const chat = await findOrCreateChat(senderId, receiverId);

    const message = await Message.create({
      chat: chat._id,
      sender: senderId,
      receiver: receiverId,
      messageType: 'post',
      text: 'Shared a post',
      sharedPost: postId,
    });

    await Chat.findByIdAndUpdate(chat._id, {
      lastMessage: 'Shared a post',
      lastMessageAt: new Date(),
    });

    const freshChat = await Chat.findById(chat._id).populate(
      'participants',
      'username bio profileImageUrl followers following'
    );

    const populatedMessage = await getPopulatedMessage(message._id);

    res.json({
      success: true,
      chat: formatChat(freshChat, senderId),
      message: populatedMessage,
    });
  } catch (error) {
    console.error('Send post error:');
    res.status(500).json({
      success: false,
      error: 'Could not send post.',
    });
  }
});

app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    return res.status(400).json({
      success: false,
      error: 'Invalid upload.',
    });
  }

  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Upload error.',
    });
  }

  next();
});

if (require.main === module) {
  if (!process.env.MONGO_URI) throw new Error('Set MONGO_URI before starting.');
  mongoose.connect(process.env.MONGO_URI)
    .then(() => app.listen(PORT, '0.0.0.0'))
    .catch(() => { console.error('Database connection failed.'); process.exitCode = 1; });
}
module.exports = app;
