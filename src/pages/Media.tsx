import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { useMediaUrl, useMediaVisibility, type MediaUrlLoader } from "@/hooks/useMediaUrl";
import { createMediaThumbnail, mediaCardUrl, mediaObjectUrl } from "@/utils/mediaFiles";
import { isViewingOtherUser } from "@/utils/viewAs";
import { newLocalId } from "@/lib/local-ids";
import { Link } from "@/lib/router-compat";
import { START_YEAR, END_YEAR } from "@/types/student";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  loadMediaMetadata,
  saveMediaItemLocal,
  deleteMediaMetadataLocal,
  speedUpMediaThumbnails,
  verifyMediaLibrary,
  repairMediaLibrary,
  deleteLostMediaLibrary,
  getActiveYear,
  setActiveYear,
  type MediaMetadataRow,
  type MediaThumbnailBackfillProgress,
  type MediaIntegrityReport,
} from "@/utils/storage";
import {
  MEDIA_ACCEPT,
  classifyMediaFile,
  countMediaKinds,
  documentKindLabel,
  filterMediaByKind,
  formatMediaSize,
  groupMediaByMonth,
  hijriMonthOf,
  hijriMonthTitle,
  mediaKindLabel,
  mediaKindNoun,
  normalizeMediaKind,
  type MediaDocumentKind,
  type MediaKindFilter,
} from "@/lib/mediaLibrary";
import {
  AlertTriangle,
  ArrowRight,
  ListChecks,
  RefreshCw,
  Download,
  Info,
  ExternalLink,
  File,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Play,
  Presentation,
  Trash2,
  Upload,
  Video,
  X,
  Zap,
} from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

/**
 * مكتبة الوسائط — صور وفيديوهات ومستندات، مصنّفة حسب النوع والشهر الهجري.
 *
 * السرعة هنا ليست تجميلاً: الشبكة لا تُحمّل إلا المصغّرات الصغيرة، ولا تُطلب
 * إلا البطاقات الظاهرة (تحميل مؤجَّل)، وكل ملف جديد يُحفظ بحفظ قاعدة واحد.
 */

const FILTERS: Array<{ value: MediaKindFilter; label: string }> = [
  { value: "all", label: "الكل" },
  { value: "image", label: mediaKindLabel("image") },
  { value: "video", label: mediaKindLabel("video") },
  { value: "document", label: mediaKindLabel("document") },
];

const DocumentIcon = ({ kind, className }: { kind: string | null; className?: string }) => {
  switch (kind) {
    case "excel":
      return <FileSpreadsheet className={className} />;
    case "powerpoint":
      return <Presentation className={className} />;
    case "word":
    case "text":
      return <FileText className={className} />;
    case "pdf":
      return <FileText className={className} />;
    default:
      return <File className={className} />;
  }
};

interface MediaCardProps {
  item: MediaMetadataRow;
  loader: MediaUrlLoader;
  readOnly: boolean;
  onPreview: (item: MediaMetadataRow) => void;
  onDelete: (item: MediaMetadataRow) => void;
  onDownload: (item: MediaMetadataRow) => void;
  onInfo: (item: MediaMetadataRow) => void;
}

const MediaCard = ({
  item,
  loader,
  readOnly,
  onPreview,
  onDelete,
  onDownload,
  onInfo,
}: MediaCardProps) => {
  const { ref, visible } = useMediaVisibility();
  const { url, loading, error, retry } = useMediaUrl(item.id, loader, visible);
  const kind = normalizeMediaKind(item.file_type);
  const isDocument = kind === "document";

  return (
    <ContextMenu dir="rtl">
      <ContextMenuTrigger asChild>
        <div
          ref={ref}
          className="group relative overflow-hidden rounded-[1.5rem] border border-white/70 bg-card/90 shadow-lg shadow-primary/5 transition-shadow hover:shadow-xl"
        >
          <button
            type="button"
            onClick={() => onPreview(item)}
            className="block aspect-square w-full overflow-hidden"
            aria-label={`فتح ${item.title}`}
          >
            {isDocument ? (
              <span className="flex h-full w-full flex-col items-center justify-center gap-2 bg-muted/60 p-3 text-center">
                <DocumentIcon
                  kind={item.document_kind ?? null}
                  className="h-12 w-12 text-primary"
                />
                <span className="text-[11px] font-semibold text-muted-foreground">
                  {documentKindLabel((item.document_kind ?? null) as MediaDocumentKind | null)}
                </span>
              </span>
            ) : url ? (
              <img
                src={url}
                alt={item.title}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
              />
            ) : loading ? (
              <span className="flex h-full w-full items-center justify-center bg-muted/50">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </span>
            ) : error ? (
              <span
                className="flex h-full w-full flex-col items-center justify-center gap-1 bg-muted/50 p-2 text-center"
                title={error}
              >
                <AlertTriangle className="h-7 w-7 text-destructive" />
                <span className="text-[10px] leading-tight text-muted-foreground">{error}</span>
              </span>
            ) : (
              <span className="flex h-full w-full items-center justify-center bg-muted/50">
                {kind === "video" ? (
                  <Video className="h-10 w-10 text-muted-foreground" />
                ) : (
                  <ImageIcon className="h-10 w-10 text-muted-foreground" />
                )}
              </span>
            )}
            {kind === "video" && (
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <span className="rounded-full bg-black/55 p-2 text-white">
                  <Play className="h-5 w-5" />
                </span>
              </span>
            )}
          </button>

          {error && !isDocument && !url && (
            <button
              type="button"
              onClick={retry}
              className="absolute inset-x-3 top-[58%] flex items-center justify-center gap-1 rounded-full bg-primary px-2 py-1 text-[11px] font-semibold text-primary-foreground shadow"
            >
              <RefreshCw className="h-3 w-3" />
              إعادة المحاولة
            </button>
          )}

          <div className="space-y-1 p-2">
            <p className="truncate text-xs font-medium" title={item.title}>
              {item.title}
            </p>
            <div className="flex items-center justify-between gap-2">
              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                {isDocument
                  ? documentKindLabel((item.document_kind ?? null) as MediaDocumentKind | null)
                  : mediaKindNoun(kind)}
              </Badge>
              <span className="text-[10px] text-muted-foreground">
                {formatMediaSize(item.file_size)}
              </span>
            </div>
          </div>

          <button
            type="button"
            aria-label={`حذف ${item.title}`}
            disabled={readOnly}
            onClick={() => onDelete(item)}
            className="absolute left-1 top-1 rounded-full bg-destructive p-1 text-destructive-foreground opacity-0 transition-opacity group-hover:opacity-100 disabled:hidden"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => onPreview(item)}>
          <ExternalLink className="ml-2 h-4 w-4" />
          فتح باستخدام
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onDownload(item)}>
          <Download className="ml-2 h-4 w-4" />
          تنزيل للهاتف
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onInfo(item)}>
          <Info className="ml-2 h-4 w-4" />
          معلومات الملف
        </ContextMenuItem>
        <ContextMenuItem
          disabled={readOnly}
          onSelect={() => onDelete(item)}
          className="text-destructive"
        >
          <Trash2 className="ml-2 h-4 w-4" />
          حذف
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
};

const Media = () => {
  const [selectedYear, setSelectedYear] = useState("");
  const [mediaItems, setMediaItems] = useState<MediaMetadataRow[]>([]);
  const [kindFilter, setKindFilter] = useState<MediaKindFilter>("all");
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadLabel, setUploadLabel] = useState("");
  const [previewItem, setPreviewItem] = useState<MediaMetadataRow | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [infoItem, setInfoItem] = useState<MediaMetadataRow | null>(null);
  const [speeding, setSpeeding] = useState(false);
  const [speedProgress, setSpeedProgress] = useState<MediaThumbnailBackfillProgress | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [integrity, setIntegrity] = useState<MediaIntegrityReport | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [deletingLost, setDeletingLost] = useState(false);
  const loadVersion = useRef(0);
  const previewUrlRef = useRef<string | null>(null);
  const readOnly = isViewingOtherUser();
  const { toast } = useToast();
  const { user } = useAuth();

  const loadMedia = useCallback(async () => {
    if (!user || !selectedYear) return;
    const version = ++loadVersion.current;
    setLoading(true);
    try {
      const items = await loadMediaMetadata(selectedYear);
      if (version !== loadVersion.current) return;
      setMediaItems(items);
    } catch (error) {
      console.error("تعذّر قراءة الوسائط المحلية", error);
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [user, selectedYear]);

  useEffect(() => {
    void getActiveYear().then((year) => setSelectedYear(year || String(START_YEAR)));
  }, []);

  useEffect(() => {
    void loadMedia();
    const refresh = () => void loadMedia();
    window.addEventListener("online", refresh);
    return () => window.removeEventListener("online", refresh);
  }, [loadMedia]);

  // خرائط ثابتة لكل تحديث للقائمة: تحافظ على ثبات دوال التحميل في البطاقات.
  const itemLookup = useMemo(
    () => new Map(mediaItems.map((item) => [item.id, item])),
    [mediaItems],
  );
  const loadCardUrl = useCallback<MediaUrlLoader>(
    async (id) => {
      const item = itemLookup.get(id);
      return item ? mediaCardUrl(item) : null;
    },
    [itemLookup],
  );

  const counts = useMemo(() => countMediaKinds(mediaItems), [mediaItems]);
  const visibleItems = useMemo(
    () => filterMediaByKind(mediaItems, kindFilter),
    [mediaItems, kindFilter],
  );
  const groups = useMemo(() => groupMediaByMonth(visibleItems, { order: "desc" }), [visibleItems]);

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length || !user || readOnly || uploading) return;

    setUploading(true);
    const month = hijriMonthOf();
    let saved = 0;

    for (const [index, file] of files.entries()) {
      setUploadLabel(`جارٍ حفظ ${index + 1} من ${files.length}...`);
      try {
        const info = classifyMediaFile({ name: file.name, type: file.type, size: file.size });
        const thumbnail = info.thumbnailEligible
          ? await createMediaThumbnail(file, info.kind)
          : null;
        const row = await saveMediaItemLocal({
          id: newLocalId(),
          file,
          fileName: file.name,
          year: selectedYear,
          month,
          thumbnail,
        });
        if (!row) throw new Error("تعذّر حفظ بيانات الملف");
        saved += 1;
      } catch (error) {
        toast({
          title: "تعذّر حفظ الملف",
          description: `${file.name}: ${error instanceof Error ? error.message : String(error)}`,
          variant: "destructive",
        });
      }
    }

    setUploading(false);
    setUploadLabel("");
    await loadMedia();
    if (saved > 0) {
      toast({
        title: "حفظ الوسائط",
        description: `تم حفظ ${saved} من ${files.length} ملف على الجهاز؛ تُرفع عند الاتصال`,
      });
    }
  };

  const handleDownload = async (item: MediaMetadataRow) => {
    try {
      const url = await mediaObjectUrl(item.id, item.file_path, item.file_size);
      if (!url) throw new Error("الملف غير متوفر على هذا الجهاز؛ اتصل بالإنترنت أولاً");
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.title || "document";
      anchor.target = "_blank";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      if (url.startsWith("blob:")) setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      toast({
        title: "تعذّر تنزيل الملف",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    }
  };

  const handleDelete = async (item: MediaMetadataRow) => {
    if (readOnly) return;
    if (!confirm("هل أنت متأكد من حذف هذا الملف؟")) return;
    await deleteMediaMetadataLocal(item.id);
    await loadMedia();
    toast({ title: "تم الحذف", variant: "destructive" });
  };

  /** زر «فحص الوسائط»: يقارن كل سجل بملفه محلياً وفي السحابة. */
  const handleVerify = async () => {
    if (verifying) return;
    setVerifying(true);
    try {
      setIntegrity(await verifyMediaLibrary(selectedYear));
    } catch (error) {
      toast({
        title: "تعذّر فحص الوسائط",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setVerifying(false);
    }
  };

  /** يعيد جدولة رفع الملفات الموجودة على هذا الجهاز فقط. */
  const handleRepair = async () => {
    if (!integrity || repairing) return;
    setRepairing(true);
    try {
      const count = await repairMediaLibrary(integrity);
      toast({
        title: "إصلاح الوسائط",
        description: `جُدول رفع ${count} ملف إلى السحابة؛ أبقِ التطبيق مفتوحاً ومتصلاً حتى تكتمل المزامنة`,
      });
      setIntegrity(null);
    } catch (error) {
      toast({
        title: "تعذّر الإصلاح",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setRepairing(false);
    }
  };

  /** يحذف دفعة واحدة سجلات الوسائط المفقودة الظاهرة في نتيجة الفحص. */
  const handleDeleteLost = async () => {
    if (!integrity || deletingLost || readOnly || integrity.lost.length === 0) return;
    const count = integrity.lost.length;
    if (
      !confirm(
        `سيتم حذف ${count} سجل وسائط مفقود (لا ملف له على الجهاز ولا في السحابة). لا يمكن التراجع. هل تريد المتابعة؟`,
      )
    ) {
      return;
    }
    setDeletingLost(true);
    try {
      const deleted = await deleteLostMediaLibrary(integrity);
      toast({
        title: "حُذفت الوسائط المفقودة",
        description: `حُذف ${deleted} سجل مفقود.`,
        variant: "destructive",
      });
      setIntegrity(null);
      await loadMedia();
    } catch (error) {
      toast({
        title: "تعذّر حذف الوسائط المفقودة",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setDeletingLost(false);
    }
  };

  /** زر «تسريع العرض»: يجهّز المصغّرات (محلياً وفي السحابة) لتفتح الشبكة بسرعة. */
  const handleSpeedUp = async () => {
    if (speeding || !selectedYear) return;
    setSpeeding(true);
    setSpeedProgress({ done: 0, total: counts.thumbnailSources, created: 0, uploaded: 0 });
    try {
      const result = await speedUpMediaThumbnails(selectedYear, setSpeedProgress);
      await loadMedia();
      toast({
        title: "تسريع العرض",
        description:
          result.total === 0
            ? "لا توجد صور أو فيديوهات في هذه السنة"
            : result.created === 0 && result.uploaded === 0
              ? "كل الصور والفيديوهات لديها مصغّرات بالفعل"
              : `جُهّزت ${result.created} مصغّرة على هذا الجهاز ورُفعت ${result.uploaded} إلى السحابة لتظهر سريعة على الأجهزة الأخرى`,
      });
    } catch (error) {
      toast({
        title: "تعذّر تسريع العرض",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setSpeeding(false);
      setSpeedProgress(null);
    }
  };

  useEffect(() => {
    if (!previewItem) {
      setPreviewUrl(null);
      setPreviewLoading(false);
      return;
    }
    let alive = true;
    setPreviewUrl(null);
    setPreviewLoading(true);
    mediaObjectUrl(previewItem.id, previewItem.file_path, previewItem.file_size)
      .then((url) => {
        if (!alive) {
          if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
          return;
        }
        previewUrlRef.current = url;
        setPreviewUrl(url);
        setPreviewLoading(false);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        console.warn("Media preview unavailable:", error);
        setPreviewLoading(false);
      });
    return () => {
      alive = false;
      if (previewUrlRef.current?.startsWith("blob:")) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      previewUrlRef.current = null;
    };
  }, [previewItem]);

  const previewKind = previewItem ? normalizeMediaKind(previewItem.file_type) : null;
  const previewDocumentKind = (previewItem?.document_kind ?? null) as MediaDocumentKind | null;

  return (
    <div
      className="min-h-screen bg-[radial-gradient(circle_at_top_right,hsl(var(--primary)/0.14),transparent_34rem),linear-gradient(180deg,hsl(var(--background)),hsl(var(--secondary)/0.45))]"
      dir="rtl"
    >
      <header className="mx-3 mt-3 rounded-[2rem] bg-gradient-to-br from-primary via-emerald-700 to-teal-950 px-4 py-5 text-primary-foreground shadow-2xl shadow-primary/20">
        <div className="container mx-auto flex max-w-7xl items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold">الوثائق</h1>
            <p className="mt-1 text-xs text-primary-foreground/80">
              صور وفيديوهات ومستندات — مصنّفة حسب النوع والشهر الهجري
            </p>
          </div>
          <Link to="/">
            <Button variant="ghost" size="sm" className="gap-1 text-primary-foreground">
              <ArrowRight className="h-4 w-4" />
              العودة للرئيسية
            </Button>
          </Link>
        </div>
      </header>

      <div className="container mx-auto max-w-7xl space-y-5 px-3 py-5 sm:px-4 sm:py-7">
        <div className="flex flex-wrap items-center gap-3 rounded-[1.5rem] border border-white/70 bg-card/90 p-4 shadow-xl shadow-primary/5">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold">السنة:</span>
            <Select
              value={selectedYear}
              onValueChange={(value) => {
                setSelectedYear(value);
                void setActiveYear(value);
              }}
            >
              <SelectTrigger className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: END_YEAR - START_YEAR + 1 }, (_, i) => START_YEAR + i).map(
                  (year) => (
                    <SelectItem key={year} value={year.toString()}>
                      {year}هـ
                    </SelectItem>
                  ),
                )}
              </SelectContent>
            </Select>
          </div>

          <label className="cursor-pointer">
            <Button asChild disabled={uploading || readOnly} className="gap-2">
              <span>
                {uploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
                {uploading ? uploadLabel || "جارٍ الحفظ..." : "إضافة ملفات"}
              </span>
            </Button>
            <input
              disabled={uploading || readOnly}
              type="file"
              multiple
              accept={MEDIA_ACCEPT}
              onChange={handleUpload}
              className="hidden"
            />
          </label>

          <Button
            type="button"
            variant="outline"
            onClick={handleSpeedUp}
            disabled={speeding || loading || counts.thumbnailSources === 0}
            className="gap-2"
            title="إنشاء مصغّرات للملفات التي رُفعت قبل التحديث"
          >
            {speeding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
            {speeding && speedProgress
              ? `تسريع العرض ${speedProgress.done}/${speedProgress.total}`
              : "تسريع العرض"}
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={handleVerify}
            disabled={verifying || loading || counts.total === 0}
            className="gap-2"
            title="مقارنة كل ملف بنسخته على الجهاز وفي السحابة"
          >
            {verifying ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ListChecks className="h-4 w-4" />
            )}
            فحص الوسائط
          </Button>

          <span className="mr-auto text-sm text-muted-foreground">
            الملفات: <span className="font-bold text-foreground">{counts.total}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-[1.5rem] border border-white/70 bg-card/70 p-3">
          {FILTERS.map((filter) => (
            <Button
              key={filter.value}
              type="button"
              size="sm"
              variant={kindFilter === filter.value ? "default" : "outline"}
              onClick={() => setKindFilter(filter.value)}
              className="gap-2"
            >
              {filter.label}
              <span className="rounded bg-background/25 px-1.5 text-[10px]">
                {filter.value === "all" ? counts.total : counts[filter.value]}
              </span>
            </Button>
          ))}
          <span className="mr-auto text-xs text-muted-foreground">
            يدعم المستندات: PDF · Word · Excel · PowerPoint · TXT
          </span>
        </div>

        {readOnly && (
          <p className="rounded-xl border border-amber-300/60 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
            وضع الاطلاع: يمكنك العرض فقط، ولا يمكن رفع ملفات أو حذفها.
          </p>
        )}

        {loading ? (
          <div className="py-12 text-center text-muted-foreground">جارٍ التحميل...</div>
        ) : mediaItems.length === 0 ? (
          <div className="py-16 text-center text-muted-foreground">
            <ImageIcon className="mx-auto mb-4 h-16 w-16 opacity-30" />
            <p className="text-lg">لا توجد ملفات لعام {selectedYear}هـ</p>
            <p className="mt-1 text-sm">اضغط على «إضافة ملفات» لرفع صور أو فيديوهات أو مستندات</p>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="py-12 text-center text-muted-foreground">
            لا توجد ملفات من نوع «{kindFilter === "all" ? "الملفات" : mediaKindLabel(kindFilter)}»
            في هذه السنة
          </div>
        ) : (
          <div className="space-y-8">
            {groups.map((group) => (
              <section key={group.month}>
                <h2 className="mb-3 flex items-center gap-2 border-b border-border pb-2 text-lg font-bold text-primary">
                  <span>📅 {hijriMonthTitle(group.month, selectedYear)}</span>
                  <Badge variant="secondary" className="text-[10px]">
                    {group.items.length}
                  </Badge>
                </h2>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {group.items.map((item) => (
                    <MediaCard
                      key={item.id}
                      item={item}
                      loader={loadCardUrl}
                      readOnly={readOnly}
                      onPreview={setPreviewItem}
                      onDelete={handleDelete}
                      onDownload={handleDownload}
                      onInfo={setInfoItem}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      <Dialog open={Boolean(integrity)} onOpenChange={(open) => !open && setIntegrity(null)}>
        <DialogContent dir="rtl" className="max-h-[85vh] overflow-y-auto sm:max-w-md">
          <h2 className="text-lg font-bold">نتيجة فحص الوسائط</h2>
          {integrity && (
            <div className="space-y-4 text-sm">
              <p>
                الإجمالي <b>{integrity.total}</b> — سليمة <b>{integrity.ok}</b>
                {!integrity.cloudChecked && (
                  <span className="mt-1 block text-xs text-muted-foreground">
                    تعذّر فحص السحابة (يلزم اتصال وتسجيل دخول)، فالنتيجة تخص هذا الجهاز فقط.
                  </span>
                )}
              </p>

              {integrity.cloudOnly.length > 0 && (
                <p className="text-muted-foreground">
                  {integrity.cloudOnly.length} ملف في السحابة فقط، وسيُنزَّل عند فتحه.
                </p>
              )}

              {integrity.localOnly.length > 0 && (
                <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
                  <p className="font-semibold">
                    {integrity.localOnly.length} ملف على هذا الجهاز لم يُرفع للسحابة
                  </p>
                  <p className="text-xs text-muted-foreground">
                    لن تظهر على الأجهزة الأخرى حتى تُرفع. اضغط «رفع الآن» من الجهاز الذي صُوّرت عليه.
                  </p>
                  <ul className="list-disc space-y-0.5 pr-5 text-xs">
                    {integrity.localOnly.slice(0, 20).map((issue) => (
                      <li key={issue.id} className="break-all">
                        {issue.title}
                      </li>
                    ))}
                  </ul>
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleRepair}
                    disabled={repairing || readOnly}
                    className="gap-2"
                  >
                    {repairing && <Loader2 className="h-4 w-4 animate-spin" />}
                    رفع الآن
                  </Button>
                </div>
              )}

              {integrity.lost.length > 0 && (
                <div className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3">
                  <p className="font-semibold">
                    {integrity.lost.length} ملف مفقود (لا على الجهاز ولا في السحابة)
                  </p>
                  <p className="text-xs text-muted-foreground">
                    لا يمكن استعادتها من هنا. إن كانت عندك نسخة احتياطية بصيغة .db فاستعدها من
                    المزامنة والنسخ الاحتياطي، أو احذف السجل وأعد رفع الملف.
                  </p>
                  <ul className="list-disc space-y-0.5 pr-5 text-xs">
                    {integrity.lost.slice(0, 20).map((issue) => (
                      <li key={issue.id} className="break-all">
                        {issue.title}
                      </li>
                    ))}
                  </ul>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={handleDeleteLost}
                    disabled={deletingLost || readOnly}
                    className="gap-2"
                  >
                    {deletingLost && <Loader2 className="h-4 w-4 animate-spin" />}
                    حذف كل المفقودة ({integrity.lost.length})
                  </Button>
                </div>
              )}

              {integrity.unverified.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {integrity.unverified.length} ملف ليس على الجهاز وتعذّر التحقق من السحابة.
                </p>
              )}

              {integrity.localOnly.length === 0 &&
                integrity.lost.length === 0 &&
                integrity.unverified.length === 0 && (
                  <p className="font-semibold text-emerald-600">كل الوسائط سليمة ✅</p>
                )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(infoItem)} onOpenChange={(open) => !open && setInfoItem(null)}>
        <DialogContent dir="rtl" className="sm:max-w-md">
          <h2 className="text-lg font-bold">معلومات الملف</h2>
          {infoItem && (
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-muted-foreground">الاسم</dt>
                <dd className="break-all font-medium">{infoItem.title}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">النوع</dt>
                <dd>{mediaKindLabel(normalizeMediaKind(infoItem.file_type))}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">الحجم</dt>
                <dd>{formatMediaSize(infoItem.file_size)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">تاريخ الإضافة</dt>
                <dd>
                  {infoItem.created_at ? new Date(infoItem.created_at).toLocaleString("ar") : "—"}
                </dd>
              </div>
            </dl>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(previewItem)} onOpenChange={(open) => !open && setPreviewItem(null)}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-hidden p-0">
          <button
            type="button"
            onClick={() => setPreviewItem(null)}
            className="absolute left-2 top-2 z-10 rounded-full bg-background/80 p-1"
            aria-label="إغلاق"
          >
            <X className="h-5 w-5" />
          </button>

          {!previewItem ? null : previewLoading ? (
            <div className="flex h-56 items-center justify-center gap-2 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              جارٍ تجهيز الملف...
            </div>
          ) : !previewUrl ? (
            <div className="space-y-3 p-6 text-center">
              <DocumentIcon
                kind={previewItem.document_kind ?? null}
                className="mx-auto h-12 w-12 text-primary"
              />
              <p className="font-semibold">{previewItem.title}</p>
              <p className="text-sm text-muted-foreground">
                الملف غير محفوظ على هذا الجهاز — اتصل بالإنترنت لتنزيله
              </p>
            </div>
          ) : previewKind === "image" ? (
            <img
              src={previewUrl}
              alt={previewItem.title}
              className="max-h-[85vh] w-full object-contain"
            />
          ) : previewKind === "video" ? (
            <video src={previewUrl} controls className="max-h-[85vh] w-full" />
          ) : (
            <div className="flex max-h-[85vh] flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{previewItem.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {documentKindLabel(previewDocumentKind)} ·{" "}
                    {formatMediaSize(previewItem.file_size)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button asChild size="sm" variant="outline" className="gap-1">
                    <a
                      href={previewUrl}
                      download={previewItem.title}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Download className="h-4 w-4" />
                      تنزيل
                    </a>
                  </Button>
                  <Button asChild size="sm" className="gap-1">
                    <a href={previewUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="h-4 w-4" />
                      فتح
                    </a>
                  </Button>
                </div>
              </div>
              {previewItem.mime_type === "application/pdf" ||
              previewItem.file_path.toLowerCase().endsWith(".pdf") ? (
                <iframe src={previewUrl} title={previewItem.title} className="h-[70vh] w-full" />
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
                  <DocumentIcon
                    kind={previewItem.document_kind ?? null}
                    className="h-16 w-16 text-primary"
                  />
                  <p className="text-sm text-muted-foreground">
                    هذا النوع لا يُعرض داخل الصفحة؛ استخدم «فتح» أو «تنزيل».
                  </p>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Media;
