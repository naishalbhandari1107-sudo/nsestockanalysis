from enum import IntEnum

class TradeStatus(IntEnum):
    PENDING = 1
    PICKED = 2
    IN_PROCESS = 3
    DONE = 4
    LEAVE = 5
    NA = 6
    CLOSED = 7
    SKIPPED = 8
    FALL = 9

def get_status_name(status_value):
    """Convert status integer or enum to readable string name"""
    if status_value is None:
        return None
    
    # Try converting raw int to TradeStatus
    if isinstance(status_value, int) and not isinstance(status_value, TradeStatus):
        try:
            status_value = TradeStatus(status_value)
        except ValueError:
            return str(status_value)
            
    if isinstance(status_value, TradeStatus):
        return status_value.name  # Returns e.g. 'DONE', 'PENDING'
        
    return str(status_value)
