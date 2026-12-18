import { chromium, BrowserContext, Locator, Page } from "@playwright/test";
import fs from "fs";
import path from "path";

const FILE_VERSION = "PERSONAL_PROFILE_POST_CONFIRMATION_V12";

type Caption = {
  keyword: string;
  content: string;
  hashtags: string[];
  fullCaption: string;
};

type SavedCaptions = {
  campaign: string;
  generatedAt: string;
  captions: Caption[];
};

type Campaign = {
  name: string;
  imageFolder: string;
  imageCount?: number;
  randomImages?: boolean;
  mainKeyword: string;
  primaryKeywords?: string[];
  productKeywords?: string[];
  audienceKeywords?: string[];
  angles?: string[];
  hashtags?: string[];
  secondaryOccasions?: string[];
  instruction?: string;
};

type PersonalPostingState = {
  campaign: string;
  nextCaptionIndex: number;
};

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const CAMPAIGNS_DIR = path.join(ROOT, "campaigns");

const CAPTIONS_FILE = path.join(DATA_DIR, "captions.json");
const STATE_FILE = path.join(
  DATA_DIR,
  "personal-posting-state.json"
);

const CAMPAIGN_CONFIG_FILE = path.join(
  ROOT,
  "config",
  "campaign-config.json"
);
const TEST_MODE = false;
const ACTION_TIMEOUT = 15_000;

/*
 * Cùng profile Facebook đang dùng cho project hiện tại.
 * Không tạo profile/login mới.
 */
const PROFILE_DIR = path.join(
  ROOT,
  ".browser-profile"
);

function readJson<T>(file: string): T {
  if (!fs.existsSync(file)) {
    throw new Error(`Không tìm thấy file:\n${file}`);
  }

  return JSON.parse(
    fs.readFileSync(file, "utf8")
  ) as T;
}

function writeJson(
  file: string,
  data: unknown
): void {
  fs.writeFileSync(
    file,
    JSON.stringify(data, null, 2),
    "utf8"
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}



function shuffle<T>(array: T[]): T[] {
  const result = [...array];

  for (
    let i = result.length - 1;
    i > 0;
    i--
  ) {
    const j =
      Math.floor(
        Math.random() * (i + 1)
      );

    [result[i], result[j]] =
      [result[j], result[i]];
  }

  return result;
}

function getCurrentCampaignName(): string {
  const config =
    readJson<{
      currentCampaign?: string;
      campaign?: string;
      current?: string;
    }>(CAMPAIGN_CONFIG_FILE);

  const campaignName =
    config.currentCampaign ??
    config.campaign ??
    config.current;

  if (
    typeof campaignName === "string" &&
    campaignName.trim()
  ) {
    return campaignName.trim();
  }

  throw new Error(
    "Không xác định được currentCampaign trong campaign-config.json."
  );
}

function loadCampaign(
  campaignName: string
): Campaign {
  const file = path.join(
    CAMPAIGNS_DIR,
    `${campaignName}.json`
  );

  if (!fs.existsSync(file)) {
    throw new Error(
      `Không tìm thấy campaign:\n${file}`
    );
  }

  return readJson<Campaign>(file);
}

function getImages(
  imageFolder: string
): string[] {
  if (!fs.existsSync(imageFolder)) {
    throw new Error(
      `Không tìm thấy imageFolder:\n${imageFolder}`
    );
  }

  const allowedExtensions =
    new Set([
      ".jpg",
      ".jpeg",
      ".png",
      ".webp",
      ".bmp"
    ]);

  const files =
    fs
      .readdirSync(imageFolder)
      .filter((file) =>
        allowedExtensions.has(
          path.extname(file).toLowerCase()
        )
      )
      .map((file) =>
        path.join(
          imageFolder,
          file
        )
      );

  if (files.length === 0) {
    throw new Error(
      `Không có ảnh hợp lệ trong:\n${imageFolder}`
    );
  }

  return files;
}

function loadState(
  campaignName: string
): PersonalPostingState {
  if (!fs.existsSync(STATE_FILE)) {
    const initialState: PersonalPostingState = {
      campaign: campaignName,
      nextCaptionIndex: 0
    };

    writeJson(
      STATE_FILE,
      initialState
    );

    return initialState;
  }

  const state =
    readJson<PersonalPostingState>(
      STATE_FILE
    );

  /*
   * Campaign đổi:
   * reset vòng caption về đầu.
   */
  if (
    state.campaign !==
    campaignName
  ) {
    console.log(
      `🔄 Campaign đổi: ${state.campaign || "(trống)"} → ${campaignName}`
    );

    state.campaign =
      campaignName;
    state.nextCaptionIndex = 0;

    writeJson(
      STATE_FILE,
      state
    );

    return state;
  }

  return state;
}

async function waitForFacebook(
  page: Page
): Promise<void> {
  const url =
    page.url().toLowerCase();

  if (
    url.includes("/login") ||
    url.includes("/checkpoint") ||
    url.includes("/two_step_verification")
  ) {
    throw new Error(
      "Facebook chưa ở trạng thái đăng nhập ổn định."
    );
  }

  await page.waitForTimeout(1_500);
}

async function findVisibleText(
  page: Page,
  patterns: RegExp[]
): Promise<Locator | null> {
  for (const pattern of patterns) {
    const locator =
      page.getByText(pattern).last();

    if (
      await locator
        .isVisible()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  return null;
}

/* ============================================================
   PERSONAL PROFILE COMPOSER
============================================================ */

async function findComposer(
  page: Page
): Promise<Locator | null> {
  // Không thao tác với nền trang nếu Facebook đang mở hộp thoại New note.
  // "Share a thought..." là lối vào Notes, KHÔNG phải trình tạo bài viết.
  const newNoteDialog = page
    .getByText("New note", { exact: true })
    .last();

  if (await newNoteDialog.isVisible().catch(() => false)) {
    console.log("⚠️ Facebook đang mở New note; bỏ qua để tránh nhập nhầm nội dung.");
    return null;
  }

  const exactTexts = [
    "Write something...",
    "Create a post",
    "Tạo bài viết",
    "Bạn đang nghĩ gì",
    "What's on your mind?"
  ];

  for (const text of exactTexts) {
    const locator =
      page
        .getByText(
          text,
          { exact: true }
        )
        .last();

    if (
      await locator
        .isVisible()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  const selectors = [
    '[aria-label*="Create a post"]',
    '[aria-label*="Tạo bài viết"]',
    '[aria-label*="Bạn đang nghĩ gì"]',
    '[aria-label*="What\'s on your mind"]',
    '[role="button"]:has-text("Write something")',
    '[role="button"]:has-text("What\'s on your mind")',
    '[role="button"]:has-text("Bạn đang nghĩ gì")'
  ];

  for (const selector of selectors) {
    const locator =
      page
        .locator(selector)
        .last();

    if (
      await locator
        .isVisible()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  return null;
}

async function openComposer(
  page: Page
): Promise<void> {
  const composer =
    await findComposer(page);

  if (!composer) {
    throw new Error(
      "Không tìm thấy ô tạo bài viết trên trang cá nhân."
    );
  }

  await composer.click({
    timeout: ACTION_TIMEOUT
  });

  await page.waitForTimeout(1_500);
}

async function findPostTextbox(
  page: Page
): Promise<Locator | null> {
  const selectors = [
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"]',
    'div[role="textbox"]',
    "textarea"
  ];

  for (const selector of selectors) {
    const locator =
      page
        .locator(selector)
        .last();

    if (
      await locator
        .isVisible()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  return null;
}

async function fillCaption(
  page: Page,
  caption: string
): Promise<void> {
  const textbox =
    await findPostTextbox(page);

  if (!textbox) {
    throw new Error(
      "Không tìm thấy ô nhập caption."
    );
  }

  await textbox.click();
  await textbox.fill(caption);

  // Blur the caption field so Facebook closes the hashtag autocomplete.
  // This does not click a navigation control or leave the composer.
  await textbox.evaluate((element) => {
    (element as HTMLElement).blur();
  }).catch(() => undefined);

  await page.waitForTimeout(700);
}

/* ============================================================
   PHOTO / VIDEO
============================================================ */

async function findPhotoVideoButton(
  page: Page
): Promise<Locator | null> {
  const selectors = [
    '[aria-label*="Photo/video"]',
    '[aria-label*="Photo / video"]',
    '[aria-label*="Add photos or videos"]',
    '[aria-label*="Add photo or video"]',
    '[aria-label*="Ảnh/video"]',
    '[aria-label*="Ảnh / video"]',
    '[aria-label*="Thêm ảnh hoặc video"]'
  ];

  for (const selector of selectors) {
    const locator =
      page
        .locator(selector)
        .last();

    if (
      await locator
        .isVisible()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  // Facebook's current personal composer uses this exact dropzone label.
  // Clicking it directly also dismisses the hashtag autocomplete without
  // navigating away from the unfinished composer.
  const addPhotosText = page.getByText(
    "Add photos or videos",
    { exact: true }
  ).last();

  if (await addPhotosText.isVisible().catch(() => false)) {
    return addPhotosText;
  }

  return await findVisibleText(
    page,
    [
      /Photo\s*\/?\s*video/i,
      /Add photos? or videos?/i,
      /Thêm ảnh hoặc video/i,
      /Ảnh\s*\/?\s*video/i
    ]
  );
}

async function uploadImages(
  page: Page,
  imagePaths: string[]
): Promise<void> {
  if (imagePaths.length === 0) {
    throw new Error("Bài này không có ảnh.");
  }

  for (const imagePath of imagePaths) {
    if (!fs.existsSync(imagePath)) {
      throw new Error(`Không tìm thấy ảnh:\n${imagePath}`);
    }
  }

  console.log(`🖼️ Upload ${imagePaths.length} ảnh...`);

  // Facebook thường render input[type=file] ẩn bên trong composer.
  // setInputFiles() tác động trực tiếp lên input, không cần click dropzone
  // (vốn có thể bị lớp autocomplete hashtag che hoặc chặn pointer events).
  const allFileInputs = page.locator('input[type="file"]');
  const inputCount = await allFileInputs.count();
  console.log(`🔎 Số input[type=file] đang có: ${inputCount}`);

  if (inputCount > 0) {
    const imageInputs = page.locator(
      'input[type="file"][accept*="image"]'
    );
    const imageInputCount = await imageInputs.count();

    // Ưu tiên input nhận ảnh; chỉ dùng input cuối cùng làm fallback
    // nếu Facebook không công khai thuộc tính accept.
    const targetInput = imageInputCount > 0
      ? imageInputs.last()
      : allFileInputs.last();

    const accept = await targetInput.getAttribute('accept').catch(() => null);
    console.log(
      `📎 Dùng file input trực tiếp (accept=${accept ?? 'không khai báo'}).`
    );

    await targetInput.setInputFiles(imagePaths, {
      timeout: ACTION_TIMEOUT
    });

    console.log(
      `✅ Đã gán ${imagePaths.length} ảnh trực tiếp vào input[type=file].`
    );
    await page.waitForTimeout(5_000);
    return;
  }

  // Chỉ khi composer chưa tạo input file mới thử click vùng upload.
  console.log('⚠️ Chưa có input[type=file], thử kích hoạt vùng Add photos or videos...');
  const uploadArea = await findPhotoVideoButton(page);
  if (!uploadArea) {
    throw new Error(
      'Không tìm thấy file input hoặc vùng Add photos or videos trong composer.'
    );
  }

  const chooserPromise = page.waitForEvent('filechooser', {
    timeout: ACTION_TIMEOUT
  }).catch(() => null);

  // Không force click: nếu bị overlay chặn thì dừng rõ ràng thay vì click nhầm.
  await uploadArea.click({ timeout: ACTION_TIMEOUT });
  const chooser = await chooserPromise;

  if (chooser) {
    await chooser.setFiles(imagePaths);
    console.log(`✅ Đã gửi ${imagePaths.length} ảnh vào file chooser.`);
    await page.waitForTimeout(5_000);
    return;
  }

  // Facebook có thể tạo input sau khi mở vùng upload.
  const inputsAfterClick = page.locator('input[type="file"]');
  const countAfterClick = await inputsAfterClick.count();
  if (countAfterClick > 0) {
    const imageInputsAfterClick = page.locator(
      'input[type="file"][accept*="image"]'
    );
    const targetInput = await imageInputsAfterClick.count() > 0
      ? imageInputsAfterClick.last()
      : inputsAfterClick.last();

    await targetInput.setInputFiles(imagePaths, {
      timeout: ACTION_TIMEOUT
    });
    console.log(`✅ Đã gửi ${imagePaths.length} ảnh qua input được tạo sau khi click.`);
    await page.waitForTimeout(5_000);
    return;
  }

  throw new Error(
    'Facebook không tạo file input và cũng không mở file chooser sau khi click vùng upload.'
  );
}

/* ============================================================
   POST
============================================================ */

async function findPostButton(
  page: Page
): Promise<Locator | null> {
  const selectors = [
    '[aria-label="Post"]',
    '[aria-label="Đăng"]',
    'div[role="button"]:has-text("Post")',
    'div[role="button"]:has-text("Đăng")'
  ];

  for (const selector of selectors) {
    const locator =
      page
        .locator(selector)
        .last();

    if (
      await locator
        .isVisible()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  return null;
}

class PostClickUncertainError extends Error {
  constructor(message: string) {
    super(
      `POST_CLICK_UNCERTAIN: ${message}`
    );
    this.name =
      "PostClickUncertainError";
  }
}

async function findNextButton(
  page: Page
): Promise<Locator | null> {
  const selectors = [
    '[aria-label="Next"]',
    '[aria-label="Tiếp"]',
    '[aria-label="Tiếp theo"]',
    'div[role="button"]:has-text("Next")',
    'div[role="button"]:has-text("Tiếp")',
    'button:has-text("Next")',
    'button:has-text("Tiếp")'
  ];

  for (const selector of selectors) {
    const locator = page.locator(selector).last();
    if (
      await locator.isVisible().catch(() => false) &&
      await locator.isEnabled().catch(() => true)
    ) {
      return locator;
    }
  }

  return await findVisibleText(page, [
    /^Next$/i,
    /^Tiếp$/i,
    /^Tiếp theo$/i
  ]);
}

async function clickNextAfterUpload(
  page: Page
): Promise<boolean> {
  // Facebook currently has two composer variants:
  // 1) a multi-step flow with Next, then Post settings;
  // 2) a direct composer where Post is already available after media upload.
  // Return true only when we actually advanced to the multi-step settings flow.
  const deadline = Date.now() + 12_000;

  while (Date.now() < deadline) {
    const next = await findNextButton(page);
    if (next) {
      console.log("➡️ Ảnh đã upload. Phát hiện luồng nhiều bước, click Next...");
      await next.click({ timeout: ACTION_TIMEOUT });
      await page.waitForTimeout(2_000);
      console.log("✅ Đã click Next; tiếp tục kiểm tra Post settings.");
      return true;
    }

    const postButton = await findPostButton(page);
    if (postButton) {
      console.log(
        "✅ Facebook đang dùng composer đăng trực tiếp: đã thấy nút Post, bỏ qua bước Next."
      );
      return false;
    }

    await page.waitForTimeout(400);
  }

  throw new Error(
    "Sau khi upload ảnh, không tìm thấy Next/Tiếp hoặc Post/Đăng."
  );
}

/* ============================================================
   SHARE TO STORY — ENABLE BEFORE POST
   ============================================================ */

async function getShareToStoryRow(
  page: Page
): Promise<Locator | null> {
  const selectors = [
    '[aria-label*="Share to story"]',
    '[aria-label*="Share to your story"]',
    '[aria-label*="Chia sẻ lên tin"]',
    '[aria-label*="Chia sẻ lên Story"]',
    'div[role="button"]:has-text("Share to story")',
    'div[role="button"]:has-text("Share to Story")',
    'div[role="button"]:has-text("Chia sẻ lên tin")',
    'div[role="button"]:has-text("Chia sẻ lên Story")',
    'button:has-text("Share to story")',
    'button:has-text("Share to Story")',
    'button:has-text("Chia sẻ lên tin")',
    'button:has-text("Chia sẻ lên Story")'
  ];

  for (const selector of selectors) {
    const locator = page.locator(selector).last();
    if (
      await locator.isVisible().catch(() => false) &&
      await locator.isEnabled().catch(() => true)
    ) {
      return locator;
    }
  }

  return await findVisibleText(page, [
    /^Share to story$/i,
    /^Share to Story$/i,
    /^Chia sẻ lên tin$/i,
    /^Chia sẻ lên Story$/i,
    /^Chia sẻ lên story$/i
  ]);
}

async function shareToStoryIsOn(
  page: Page
): Promise<boolean> {
  const positiveSelectors = [
    '[role="switch"][aria-checked="true"]',
    'input[type="checkbox"]:checked',
    '[aria-checked="true"]'
  ];

  for (const selector of positiveSelectors) {
    if (
      await page.locator(selector).count() > 0 &&
      await page.locator(selector).last().isVisible().catch(() => false)
    ) {
      return true;
    }
  }

  const onText = await findVisibleText(page, [
    /^On$/i,
    /^Bật$/i,
    /^Đã bật$/i
  ]);

  if (onText) {
    return true;
  }

  return false;
}

async function enableShareToStoryBeforePost(
  page: Page
): Promise<void> {
  console.log("📲 Kiểm tra Share to story trước khi Post...");

  const deadline = Date.now() + 20_000;
  let row: Locator | null = null;

  while (Date.now() < deadline) {
    row = await getShareToStoryRow(page);
    if (row) break;
    await page.waitForTimeout(500);
  }

  if (!row) {
    throw new Error(
      "Không tìm thấy mục 'Share to story' trong Post settings."
    );
  }

  await row.click({ timeout: ACTION_TIMEOUT });
  await page.waitForTimeout(1_000);

  const alwaysSharePatterns = [
    /^Always share posts to story$/i,
    /^Luôn chia sẻ bài viết lên tin$/i,
    /^Luôn chia sẻ bài viết lên Story$/i
  ];

  let alwaysShareOption: Locator | null = null;
  const optionDeadline = Date.now() + 15_000;

  while (Date.now() < optionDeadline) {
    alwaysShareOption = await findVisibleText(page, alwaysSharePatterns);
    if (alwaysShareOption) break;
    await page.waitForTimeout(400);
  }

  if (!alwaysShareOption) {
    throw new Error(
      "Không tìm thấy lựa chọn 'Always share posts to story' trong dialog Share to story."
    );
  }

  const saveButton = await findVisibleText(page, [/^Save$/i, /^Lưu$/i]);

  // On this Facebook UI, Save is disabled when "Always share posts to story"
  // is already the active setting and nothing needs saving. Do not click it.
  if (saveButton && !(await saveButton.isEnabled().catch(() => false))) {
    console.log(
      "✅ Always share posts to story đang được bật sẵn (Save disabled). Quay lại, không cần lưu."
    );

    let backButton: Locator | null = null;
    const backSelectors = [
      '[role="dialog"] button[aria-label*="Back"]',
      '[role="dialog"] button[aria-label*="back"]',
      '[role="dialog"] button[aria-label*="Quay lại"]',
      'button[aria-label*="Back"]',
      'button[aria-label*="Quay lại"]'
    ];

    for (const selector of backSelectors) {
      const candidate = page.locator(selector).last();
      if (await candidate.isVisible().catch(() => false)) {
        backButton = candidate;
        break;
      }
    }

    if (!backButton) {
      const dialog = page.locator('[role="dialog"]').last();
      if (await dialog.isVisible().catch(() => false)) {
        const buttons = dialog.locator("button");
        if (await buttons.count() > 0) {
          backButton = buttons.first();
        }
      }
    }

    if (backButton) {
      await backButton.click({ timeout: ACTION_TIMEOUT });
    } else {
      await page.keyboard.press("Escape");
    }

    const closeDeadline = Date.now() + 10_000;
    while (Date.now() < closeDeadline) {
      const stillOpen = await findVisibleText(page, alwaysSharePatterns);
      if (!stillOpen) {
        console.log("✅ Đã quay lại Post settings.");
        return;
      }
      await page.waitForTimeout(300);
    }

    throw new Error(
      "Share to story đã bật sẵn nhưng không đóng được hộp thoại bằng nút quay lại."
    );
  }

  // Save is enabled: select the desired option, then save the change.
  console.log("📲 Chọn Always share posts to story...");
  await alwaysShareOption.click({ timeout: ACTION_TIMEOUT });
  await page.waitForTimeout(700);

  const refreshedSaveButton = await findVisibleText(page, [/^Save$/i, /^Lưu$/i]);
  if (!refreshedSaveButton || !(await refreshedSaveButton.isEnabled().catch(() => false))) {
    throw new Error(
      "Không thể xác nhận nút Save sau khi chọn Always share posts to story."
    );
  }

  await refreshedSaveButton.click({ timeout: ACTION_TIMEOUT });

  const closeDeadline = Date.now() + 15_000;
  while (Date.now() < closeDeadline) {
    const stillOpen = await findVisibleText(page, alwaysSharePatterns);
    if (!stillOpen) {
      console.log("✅ Đã lưu Share to story và quay lại Post settings.");
      return;
    }
    await page.waitForTimeout(400);
  }

  throw new Error(
    "Đã click Save nhưng dialog Share to story chưa đóng."
  );
}

async function isPostComposerOpen(page: Page): Promise<boolean> {
  // Do not use findComposer() here: it also matches the profile's persistent
  // "What's on your mind?" launcher after a successful post.
  const pathname = new URL(page.url()).pathname.toLowerCase();
  if (pathname.includes("/post/create")) return true;

  // An active composer has an editable post textbox AND an enabled Post
  // action. The profile's launcher is not contenteditable and must not count.
  const textbox = await findPostTextbox(page);
  if (!textbox) return false;

  const postButton = await findPostButton(page);
  return Boolean(
    postButton &&
    await textbox.isVisible().catch(() => false) &&
    await postButton.isVisible().catch(() => false)
  );
}

function normalizePostText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    // Facebook may omit emoji, punctuation, line breaks, and zero-width
    // characters when exposing feed text through innerText.
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function getCaptionProbes(caption: string): string[] {
  const normalized = normalizePostText(caption);
  // Check progressively shorter distinctive prefixes because Facebook may
  // truncate the visible post and alter punctuation/emoji in its DOM text.
  return [52, 42, 32]
    .map((length) => normalized.slice(0, length))
    .filter((probe) => probe.length >= 28);
}

async function pageShowsCaption(
  page: Page,
  caption: string
): Promise<boolean> {
  const probes = getCaptionProbes(caption);
  if (probes.length === 0) return false;

  // Only inspect the profile feed after the composer is confirmed closed and
  // Facebook has navigated away from /post/create.
  const pathname = new URL(page.url()).pathname.toLowerCase();
  if (pathname.includes("/post/create")) return false;

  const bodyText = await page.locator("body").innerText().catch(() => "");
  const normalizedBody = normalizePostText(bodyText);
  const matchedProbe = probes.find((probe) => normalizedBody.includes(probe));

  if (matchedProbe) {
    console.log(
      `✅ Đã tìm thấy đoạn caption đặc trưng (${matchedProbe.length} ký tự sau chuẩn hóa) trên trang cá nhân.`
    );
    return true;
  }

  return false;
}

async function publishPost(
  page: Page,
  caption: string
): Promise<void> {
  let button: Locator | null = null;
  const deadline = Date.now() + 20_000;

  while (Date.now() < deadline) {
    button = await findPostButton(page);
    if (button) break;
    await page.waitForTimeout(500);
  }

  if (!button) {
    throw new Error(
      "Không tìm thấy nút Post/Đăng trong composer sau khi upload ảnh."
    );
  }

  // Click exactly once. If confirmation is delayed, never retry automatically
  // because Facebook may already have accepted the post.
  try {
    console.log("🖱️ Đang click Post đúng một lần...");
    await button.click({ timeout: ACTION_TIMEOUT });
    console.log("✅ Playwright đã thực hiện click Post; đang xác minh kết quả...");
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : String(error);
    throw new PostClickUncertainError(reason);
  }

  const confirmDeadline = Date.now() + 45_000;
  let composerClosed = false;
  let postVisible = false;
  let returnedToProfile = false;

  while (Date.now() < confirmDeadline) {
    composerClosed = !(await isPostComposerOpen(page));
    const currentUrl = page.url();
    const currentPath = new URL(currentUrl).pathname.toLowerCase();
    returnedToProfile = !currentPath.includes("/post/create");

    // The post body is rendered in the profile feed, but Facebook may omit
    // role="article" entirely. Do not inspect page text until composer is
    // closed, preventing the draft preview from being mistaken for a post.
    if (composerClosed && returnedToProfile) {
      postVisible = await pageShowsCaption(page, caption);
      if (postVisible) {
        console.log("✅ Đã tìm thấy caption trong nội dung trang cá nhân.");
        console.log("✅ Composer đã đóng và Facebook đã điều hướng khỏi composer.");
        console.log("🎉 Xác nhận đăng bài Facebook cá nhân thành công.");
        return;
      }
    }

    if (composerClosed) {
      console.log("ℹ️ Composer đã đóng; đang kiểm tra caption trong trang cá nhân...");
    }

    await page.waitForTimeout(1_000);
  }

  const currentUrl = page.url();
  throw new PostClickUncertainError(
    `Đã click Post một lần nhưng chưa xác minh được caption mới sau 45 giây. ` +
    `Composer ${composerClosed ? "đã đóng" : "vẫn đang mở"}; ` +
    `đã rời composer ${returnedToProfile ? "có" : "chưa"}; ` +
    `caption ${postVisible ? "đã tìm thấy" : "chưa tìm thấy"}; URL: ${currentUrl}. ` +
    "Không tự động click lại để tránh đăng trùng."
  );
}

/* ============================================================
   SHARE LATEST POST TO STORY
============================================================ */

async function findStoryOption(
  page: Page
): Promise<Locator | null> {
  const selectors = [
    '[aria-label="Share to your story"]',
    '[aria-label="Share to Story"]',
    '[aria-label="Share to story"]',
    '[aria-label="Chia sẻ lên tin"]',
    '[aria-label="Chia sẻ lên Story"]',
    'div[role="menuitem"]:has-text("Share to your story")',
    'div[role="menuitem"]:has-text("Share to Story")',
    'div[role="menuitem"]:has-text("Chia sẻ lên tin")',
    'div[role="button"]:has-text("Share to your story")',
    'div[role="button"]:has-text("Chia sẻ lên tin")',
    'button:has-text("Share to your story")',
    'button:has-text("Chia sẻ lên tin")'
  ];

  for (const selector of selectors) {
    const locator = page.locator(selector).last();
    if (
      await locator.isVisible().catch(() => false) &&
      await locator.isEnabled().catch(() => true)
    ) {
      return locator;
    }
  }

  return await findVisibleText(page, [
    /^Share to your story$/i,
    /^Share to Story$/i,
    /^Share to story$/i,
    /^Chia sẻ lên tin$/i,
    /^Chia sẻ lên Story$/i,
    /^Chia sẻ lên story$/i
  ]);
}

async function findPostMoreMenuButton(
  page: Page
): Promise<Locator | null> {
  const selectors = [
    '[aria-label="Actions for this post"]',
    '[aria-label="More options"]',
    '[aria-label="More"]',
    '[aria-label="Hành động cho bài viết này"]',
    '[aria-label="Tùy chọn khác"]',
    'div[role="button"][aria-haspopup="menu"]'
  ];

  for (const selector of selectors) {
    const locator = page.locator(selector).last();
    if (
      await locator.isVisible().catch(() => false) &&
      await locator.isEnabled().catch(() => true)
    ) {
      return locator;
    }
  }

  return null;
}

async function findShareButtonOnLatestPost(
  page: Page
): Promise<Locator | null> {
  const articles = page.locator('div[role="article"]');
  const count = await articles.count();

  if (count === 0) return null;

  const article = articles.last();
  const selectors = [
    '[aria-label="Share"]',
    '[aria-label="Chia sẻ"]',
    'div[role="button"]:has-text("Share")',
    'div[role="button"]:has-text("Chia sẻ")',
    'button:has-text("Share")',
    'button:has-text("Chia sẻ")'
  ];

  for (const selector of selectors) {
    const locator = article.locator(selector).last();
    if (
      await locator.isVisible().catch(() => false) &&
      await locator.isEnabled().catch(() => true)
    ) {
      return locator;
    }
  }

  return null;
}

async function legacyShareLatestPostToStory(
  page: Page
): Promise<void> {
  console.log("📲 Bắt đầu Share bài vừa đăng lên Story...");

  // Sau khi Post, quay lại profile để chắc chắn bài mới nhất đã render.
  await page.waitForTimeout(3_500);
  await page.goto("https://www.facebook.com/me", {
    waitUntil: "domcontentloaded",
    timeout: 45_000
  });
  await waitForFacebook(page);
  await page.waitForTimeout(3_000);

  // Ưu tiên tìm trực tiếp option Share to Story nếu Facebook đang hiển thị.
  let storyOption = await findStoryOption(page);

  if (!storyOption) {
    // Cách Facebook thường dùng: mở menu ... của bài mới nhất.
    const moreButton = await findPostMoreMenuButton(page);
    if (moreButton) {
      console.log("📲 Mở menu bài viết mới nhất...");
      await moreButton.click({ timeout: ACTION_TIMEOUT });
      await page.waitForTimeout(1_000);
      storyOption = await findStoryOption(page);
    }
  }

  if (!storyOption) {
    // Một số layout có nút Share dưới bài viết thay vì menu ...
    const shareButton = await findShareButtonOnLatestPost(page);
    if (shareButton) {
      console.log("📲 Mở menu Share của bài viết...");
      await shareButton.click({ timeout: ACTION_TIMEOUT });
      await page.waitForTimeout(1_000);
      storyOption = await findStoryOption(page);
    }
  }

  if (!storyOption) {
    throw new Error(
      "Đã đăng bài nhưng không tìm thấy tùy chọn 'Share to your story / Chia sẻ lên tin'."
    );
  }

  console.log("📲 Click Share to your story...");
  await storyOption.click({ timeout: ACTION_TIMEOUT });
  await page.waitForTimeout(2_000);

  // Story composer: nút xác nhận thường là Share/Chia sẻ.
  const confirmSelectors = [
    '[aria-label="Share"]',
    '[aria-label="Chia sẻ"]',
    '[aria-label="Share to story"]',
    '[aria-label="Share to your story"]',
    '[aria-label="Chia sẻ lên tin"]',
    'div[role="button"]:has-text("Share")',
    'div[role="button"]:has-text("Chia sẻ")',
    'button:has-text("Share")',
    'button:has-text("Chia sẻ")'
  ];

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    for (const selector of confirmSelectors) {
      const locator = page.locator(selector).last();
      if (
        await locator.isVisible().catch(() => false) &&
        await locator.isEnabled().catch(() => true)
      ) {
        console.log("📲 Click xác nhận Share Story...");
        await locator.click({ timeout: ACTION_TIMEOUT });
        await page.waitForTimeout(2_500);
        console.log("✅ Đã Share bài lên Story.");
        return;
      }
    }

    const textButton = await findVisibleText(page, [
      /^Share$/i,
      /^Chia sẻ$/i,
      /^Share to story$/i,
      /^Share to your story$/i,
      /^Chia sẻ lên tin$/i
    ]);

    if (textButton) {
      await textButton.click({ timeout: ACTION_TIMEOUT });
      await page.waitForTimeout(2_500);
      console.log("✅ Đã Share bài lên Story.");
      return;
    }

    await page.waitForTimeout(500);
  }

  throw new Error(
    "Đã mở Story nhưng không tìm thấy nút Share/Chia sẻ để xác nhận."
  );
}

/*
 * Những lỗi xảy ra trước khi click Post.
 * Có thể bỏ qua bài hiện tại và tiếp tục bài kế tiếp.
 */
function isSafePrePublishError(
  error: unknown
): boolean {
  const message =
    error instanceof Error
      ? error.message
      : String(error);

  if (
    message.includes(
      "POST_CLICK_UNCERTAIN:"
    )
  ) {
    return false;
  }

  const normalized =
    message.toLowerCase();

  const patterns = [
    "không tìm thấy ô tạo bài viết",
    "không tìm thấy ô nhập caption",
    "không tìm thấy nút photo/video",
    "không tìm thấy nút photo",
    "file picker",
    "filechooser",
    "file input",
    "setinputfiles",
    "upload",
    "element is not attached",
    "element is not visible",
    "intercepts pointer events",
    "waiting for",
    "timeout",
    "execution context was destroyed",
    "navigation"
  ];

  return patterns.some(
    (pattern) =>
      normalized.includes(pattern)
  );
}

/* ============================================================
   ONE PERSONAL POST
============================================================ */

async function postOne(
  page: Page,
  caption: Caption,
  images: string[],
  postNumber: number
): Promise<void> {
  console.log(
    "\n------------------------------------------"
  );

  console.log(
    `📝 Facebook cá nhân — 1 bài trong lần chạy này`
  );

  console.log(
    `🖼️ ${images.length} ảnh`
  );

  images.forEach(
    (image, index) => {
      console.log(
        `   ${index + 1}. ${path.basename(image)}`
      );
    }
  );

  /*
   * Luôn mở trang cá nhân thật.
   */
  await page.goto(
    "https://www.facebook.com/me",
    {
      waitUntil:
        "domcontentloaded",
      timeout: 45_000
    }
  );

  await waitForFacebook(
    page
  );

  await page.waitForTimeout(
    2_500
  );

  /*
   * Mở composer.
   */
  await openComposer(
    page
  );

  /*
   * Caption.
   */
  await fillCaption(
    page,
    caption.fullCaption
  );

  /*
   * Không đóng autocomplete riêng bằng Escape hoặc click heading.
   * Click trực tiếp vùng Add photos or videos sẽ đóng gợi ý và mở upload.
   */

  /*
   * Upload đủ 4 ảnh trong một lần.
   */
  await uploadImages(
    page,
    images
  );

  const hasPostSettingsStep = await clickNextAfterUpload(page);

  // Only enter Share to story settings when Facebook actually presented
  // the multi-step flow. In the direct composer there is no Next/Post settings
  // screen; do not wait for a control that is not part of that UI.
  if (hasPostSettingsStep) {
    await enableShareToStoryBeforePost(page);
  } else {
    console.log(
      "ℹ️ Composer đăng trực tiếp không có màn hình Post settings/Share to story; tiếp tục đăng bằng nút Post hiện có."
    );
  }

  /*
   * TEST_MODE chỉ dùng khi cần kiểm tra UI.
   */
  if (TEST_MODE) {
    console.log(
      "\n🧪 TEST_MODE = true"
    );

    console.log(
      "⏸️ Đã chuẩn bị bài nhưng KHÔNG click Post."
    );

    await page.pause();

    return;
  }

  /*
   * Chỉ tới đây mới click Post.
   */
  await publishPost(
    page,
    caption.fullCaption
  );

  console.log(
    "✅ Đã click Post."
  );
}

/* ============================================================
   MAIN
============================================================ */

async function main(): Promise<void> {
  console.log(
    "\n=========================================="
  );

  console.log(`🔧 Version: ${FILE_VERSION}`);

  console.log(
    "       FACEBOOK PERSONAL PROFILE POSTER"
  );

  console.log(
    "==========================================\n"
  );

  const campaignName =
    getCurrentCampaignName();

  const campaign =
    loadCampaign(
      campaignName
    );

  console.log(
    `🎯 Campaign: ${campaign.name}`
  );

  const savedCaptions =
    readJson<SavedCaptions>(
      CAPTIONS_FILE
    );

  if (
    savedCaptions.campaign !==
    campaignName
  ) {
    throw new Error(
      `Campaign hiện tại là "${campaignName}" nhưng captions.json đang thuộc campaign "${savedCaptions.campaign}". ` +
      "Hãy chạy BAT campaign-aware để generate caption mới trước."
    );
  }

  if (
    !Array.isArray(
      savedCaptions.captions
    ) ||
    savedCaptions.captions.length === 0
  ) {
    throw new Error(
      "captions.json không có caption."
    );
  }

  const captions =
    savedCaptions.captions;

  const imagesPerPost = 4;

  const randomImages =
    campaign.randomImages ??
    true;

  const allImages =
    getImages(
      campaign.imageFolder
    );

  if (
    allImages.length <
    imagesPerPost
  ) {
    throw new Error(
      `Không đủ ảnh: cần ${imagesPerPost}, có ${allImages.length}.`
    );
  }

  console.log(
    `🖼️ Tổng ảnh: ${allImages.length}`
  );

  console.log(
    `🖼️ Ảnh / bài: ${imagesPerPost}`
  );

  console.log(
    `🔀 Random ảnh: ${randomImages}`
  );

  const state =
    loadState(
      campaignName
    );

  /*
   * Chỉ mở browser một lần.
   * Mỗi lần chạy chỉ đăng một bài.
   */
  const context:
    BrowserContext =
    await chromium.launchPersistentContext(
      PROFILE_DIR,
      {
        headless: false,
        viewport: null,
        args: [
          "--start-maximized"
        ]
      }
    );

  try {
    const pages =
      context.pages();

    const page =
      pages.length > 0
        ? pages[0]
        : await context.newPage();

    /*
     * Check session.
     */
    await page.goto(
      "https://www.facebook.com/me",
      {
        waitUntil:
          "domcontentloaded",
        timeout: 45_000
      }
    );

    await waitForFacebook(
      page
    );

    const loginDetected =
      await page
        .locator(
          'input[name="email"], input[name="pass"]'
        )
        .first()
        .isVisible()
        .catch(
          () => false
        );

    if (loginDetected) {
      console.log(
        "\n⚠️ Facebook chưa đăng nhập."
      );

      console.log(
        "👉 Đăng nhập bằng tay rồi chạy lại."
      );

      return;
    }

    console.log(
      "✅ Facebook session OK."
    );

    console.log(
      `📅 Hôm nay: ${new Date().toISOString().slice(0, 10)}`
    );
let captionIndex =
      state.nextCaptionIndex % captions.length;

    // Recovery for a previous run that published successfully but failed
    // before advancing the caption state. Avoid publishing the same caption twice.
    if (await pageShowsCaption(page, captions[captionIndex].fullCaption)) {
      console.log(
        "🛡️ Caption đang chờ đã xuất hiện trên trang cá nhân; bỏ qua để tránh đăng trùng."
      );
      captionIndex = (captionIndex + 1) % captions.length;
      state.nextCaptionIndex = captionIndex;
      writeJson(STATE_FILE, state);
    }

    const caption = captions[captionIndex];

    const selectedImages = randomImages
      ? shuffle(allImages).slice(0, 4)
      : allImages.slice(0, 4);

    console.log(
      `\n✍️ Caption ${captionIndex + 1}/${captions.length}`
    );
    console.log(
      "🖼️ Personal profile: chọn đúng 4 ảnh cho bài này."
    );

    await postOne(
      page,
      caption,
      selectedImages,
      1
    );

    state.nextCaptionIndex =
      (captionIndex + 1) % captions.length;
writeJson(
      STATE_FILE,
      state
    );

    console.log(
      "🎉 Đăng bài Facebook cá nhân thành công."
    );

    console.log(
      "\n=========================================="
    );

    console.log(
      "              HOÀN TẤT"
    );

    console.log(
      "=========================================="
    );

    console.log(
      `🎯 Campaign: ${campaign.name}`
    );
console.log(
      "==========================================\n"
    );
  } finally {
    await context.close();
  }
}

main().catch(
  (error) => {
    console.error(
      "\n❌ FATAL ERROR:\n"
    );

    console.error(
      error
    );

    process.exit(1);
  }
);