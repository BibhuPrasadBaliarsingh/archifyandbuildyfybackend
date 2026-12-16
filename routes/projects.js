const express = require('express');
const router = express.Router();
const Project = require('../models/Project');
const { protectAdmin } = require('../middleware/auth');
const { sendExcel, formatDate } = require('../utils/export');
const { requireAuditReason, requireEditAuthorization, recordAuditLog } = require('../utils/auditLogger');

const TASK_KEYS = ['twoDPlan', 'threeDElevation', 'interiorDesign', 'planApproved', 'structureDetailing', 'threeDElevationDetailing', 'landscapeDesigning', 'constructionDrawing'];

const resolveProjectStatus = (project) => {
  const raw = (project.overallStatus || '').trim();
  if (raw === 'On Hold' || raw === 'Completed') return raw;
  const active = TASK_KEYS.filter(k => project[k] && project[k].status && project[k].status !== 'N/A');
  if (active.length > 0) {
    const statuses = active.map(k => project[k].status);
    if (statuses.every(s => s === 'Completed')) return 'Completed';
    if (statuses.some(s => s === 'In Progress' || s === 'Completed')) return 'In Progress';
    return 'Pending';
  }
  if (raw && raw !== 'N/A') return raw;
  if (project.projectHandOver && String(project.projectHandOver).toLowerCase() === 'yes') return 'Completed';
  return 'Pending';
};

router.get('/export', protectAdmin, async (req, res) => {
  try {
    const projects = await Project.find().sort({ createdAt: -1 });
    const headers = ['ID', 'Date', 'Client Name', 'Contact', 'Project Type', 'Location', 'Status', 'Notes', '2D Plan', '3D Elevation', 'Interior Design', 'Plan Approved', 'Structure Detailing', '3D Elevation Detailing', 'Landscape Designing', 'Construction Drawing'];
    const rows = projects.map(project => [
      project._id?.toString(),
      formatDate(project.date),
      project.clientName,
      project.contactNumber,
      project.projectType,
      project.projectLocation,
      resolveProjectStatus(project),
      project.notes,
      project.twoDPlan?.status,
      project.threeDElevation?.status,
      project.interiorDesign?.status,
      project.planApproved?.status,
      project.structureDetailing?.status,
      project.threeDElevationDetailing?.status,
      project.landscapeDesigning?.status,
      project.constructionDrawing?.status,
    ]);
    sendExcel(res, 'projects.xls', headers, rows);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/', protectAdmin, async (req, res) => {
  try {
    const projects = await Project.find().sort({ createdAt: -1 });
    res.json(projects);
  } catch (err) { res.status(500).json({ message: err.message }); }
});

router.get('/:id', protectAdmin, async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).json({ message: 'Project not found' });
    res.json(project);
  } catch (err) { res.status(500).json({ message: err.message }); }
});

router.post('/', protectAdmin, async (req, res) => {
  try {
    const project = await Project.create(req.body);
    res.status(201).json(project);
  } catch (err) { res.status(400).json({ message: err.message }); }
});

router.put('/:id', protectAdmin, async (req, res) => {
  try {
    const allowed = await requireEditAuthorization({ req, res, entityType: 'Project', entityId: req.params.id });
    if (!allowed) return;

    const reason = requireAuditReason(req, res);
    if (!reason) return;

    const beforeDoc = await Project.findById(req.params.id).lean();
    if (!beforeDoc) return res.status(404).json({ message: 'Project not found' });

    const project = await Project.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
    if (!project) return res.status(404).json({ message: 'Project not found' });

    await recordAuditLog({
      req,
      entityType: 'Project',
      entityId: project._id,
      beforeDoc,
      afterDoc: project.toObject(),
      action: 'EDIT',
      reason,
    });

    res.json(project);
  } catch (err) { res.status(400).json({ message: err.message }); }
});

router.delete('/:id', protectAdmin, async (req, res) => {
  try {
    const reason = requireAuditReason(req, res);
    if (!reason) return;

    const project = await Project.findByIdAndDelete(req.params.id);
    if (!project) return res.status(404).json({ message: 'Project not found' });

    await recordAuditLog({
      req,
      entityType: 'Project',
      entityId: project._id,
      beforeDoc: project.toObject(),
      action: 'DELETE',
      reason,
    });

    res.json({ message: 'Project deleted' });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

module.exports = router;
