#include <KPluginFactory>
#include <KTextEditor/Document>
#include <KTextEditor/MainWindow>
#include <KTextEditor/Message>
#include <KTextEditor/Plugin>
#include <KTextEditor/View>
#include <QDir>
#include <QMenu>
#include <QProcess>
#include <QPointer>

using namespace KTextEditor;

static void notify(View *view, const QString &text)
{
    auto *message = new Message(text.toHtmlEscaped(), Message::Information);
    message->setView(view);
    message->setAutoHide(4000);
    view->document()->postMessage(message);
}

class ErsaSummary : public Plugin
{
    Q_OBJECT
public:
    explicit ErsaSummary(QObject *parent, const QVariantList &) : Plugin(parent) {}

    QObject *createView(MainWindow *window) override
    {
        auto *owner = new QObject(window);
        auto attach = [owner](View *view) {
            connect(view, &View::contextMenuAboutToShow, owner, [owner](View *editor, QMenu *menu) {
                auto *action = menu->findChild<QAction *>(QStringLiteral("ersa-summary"));
                if (!action) {
                    action = menu->addAction(QStringLiteral("Summarize with Ersa"));
                    action->setObjectName(QStringLiteral("ersa-summary"));
                    connect(action, &QAction::triggered, owner, [editor] { summarize(editor); });
                    connect(owner, &QObject::destroyed, action, &QObject::deleteLater);
                }
                action->setVisible(editor->selection() && !editor->blockSelection()
                                   && editor->selectionRanges().size() == 1
                                   && editor->document()->isReadWrite());
                action->setEnabled(!editor->findChild<QProcess *>(QStringLiteral("ersa-summary-task")));
            });
        };
        for (auto *view : window->views()) attach(view);
        connect(window, &MainWindow::viewCreated, owner, attach);
        return owner;
    }

private:
    static void summarize(View *view)
    {
        auto *doc = view->document();
        if (!view->selection() || !doc->isReadWrite() || view->blockSelection()
            || view->selectionRanges().size() != 1) return;
        const auto range = view->selectionRange();
        const auto revision = doc->revision();
        const QPointer<Document> original(doc);
        const auto text = view->selectionText().toUtf8();
        if (text.size() > 8192) {
            notify(view, QStringLiteral("Select a shorter passage (up to 8 KiB)."));
            return;
        }
        auto *process = new QProcess(view);
        process->setObjectName(QStringLiteral("ersa-summary-task"));
        process->setProgram(QDir::homePath() + QStringLiteral("/.local/bin/ersa-search"));
        process->setArguments({QStringLiteral("--summarize-stdin")});
        connect(process, &QProcess::started, process, [process, text] {
            process->write(text);
            process->closeWriteChannel();
        });
        connect(process, &QProcess::errorOccurred, view, [view, process](QProcess::ProcessError error) {
            if (error == QProcess::FailedToStart) {
                notify(view, QStringLiteral("Could not start Ersa Intelligence."));
                process->deleteLater();
            }
        });
        connect(process, &QProcess::finished, view, [view, process, range, revision, original](int code, QProcess::ExitStatus status) {
            process->deleteLater();
            const auto summary = QString::fromUtf8(process->readAllStandardOutput());
            if (status != QProcess::NormalExit || code != 0 || summary.trimmed().isEmpty()) {
                const auto error = QString::fromUtf8(process->readAllStandardError()).trimmed();
                notify(view, error.isEmpty() ? QStringLiteral("Could not summarize selection.") : error.right(240));
                return;
            }
            auto *document = view->document();
            if (original != document || !document->isReadWrite() || document->revision() != revision
                || view->selectionRange() != range || view->blockSelection() || view->selectionRanges().size() != 1) {
                notify(view, QStringLiteral("Selection changed. Summary discarded."));
                return;
            }
            Document::EditingTransaction edit(document);
            if (document->replaceText(range, summary)) view->removeSelection();
        });
        notify(view, QStringLiteral("Summarizing with Ersa…"));
        process->start();
    }
};

K_PLUGIN_CLASS_WITH_JSON(ErsaSummary, "metadata.json")
#include "plugin.moc"
