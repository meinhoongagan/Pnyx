from pydantic import BaseModel, Field
from typing import List, Literal, Optional


class Block(BaseModel):
    """Represents a block of content in a section."""

    id: str
    type: Literal["bullet", "heading1", "heading2", "text"]
    content: str
    color: str  # Frontend currently only uses 'gray' or default


class Section(BaseModel):
    """Represents a section in the meeting summary"""

    title: str
    blocks: List[Block]


class MeetingNotes(BaseModel):
    """Represents the meeting notes"""

    meeting_name: str
    sections: List[Section] = Field(default_factory=list)


class People(BaseModel):
    """Represents the people in the meeting."""

    title: str
    blocks: List[Block] = Field(default_factory=list)


PeopleModel = People
MeetingNotesModel = MeetingNotes


class SummaryResponse(BaseModel):
    """Represents the meeting summary response based on a section of the transcript"""

    MeetingName: Optional[str] = "Untitled Meeting"
    People: Optional[PeopleModel] = None
    SessionSummary: Optional[Section] = None
    CriticalDeadlines: Optional[Section] = None
    KeyItemsDecisions: Optional[Section] = None
    ImmediateActionItems: Optional[Section] = None
    NextSteps: Optional[Section] = None
    MeetingNotes: Optional[MeetingNotesModel] = None
